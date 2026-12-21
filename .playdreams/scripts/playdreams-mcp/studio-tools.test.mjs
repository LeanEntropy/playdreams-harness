// studio_open's optional workdir (plan 2026-11-18 §10, Task 12): when it resolves to a checkout of
// this project the opened URL carries &edit=<checkoutId>, so that tab's manual edits save there.
// What the studio shows never depends on it. Openers are stubs: no browser is launched.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveWriteTarget } from "../art-write-root.mjs";
import { checkoutIdFor } from "../lib/art-project.mjs";
import { worktreeLayout } from "../lib/art-write-testkit.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { STUDIO_CORE_ACTIONS } from "./studio-tools.mjs";

const open = STUDIO_CORE_ACTIONS.find((a) => a.name === "studio_open");

async function run(args, studio) {
  const urls = [];
  const deps = {
    ctx: { port: 4321 },
    bootstrap: { issue: () => "c".repeat(40) },
    opener: (u) => urls.push(u),
    studio,
  };
  const result = await open.handler(args, deps);
  return { result, url: new URL(urls[0]) };
}

test("studio_open with a workdir of a linked checkout opens a tab that saves there", async () => {
  const L = worktreeLayout("studio-open-");
  const studio = { repoRoot: L.main, writeRootOpts: { runGit: L.runGit } };
  const want = resolveWriteTarget(L.main, { workdir: L.a }, { runGit: L.runGit });
  assert.equal(want.checkoutId, checkoutIdFor("agent-a1"));
  const { result, url } = await run({ route: "gallery", workdir: L.a }, studio);
  assert.equal(url.searchParams.get("edit"), want.checkoutId);
  assert.equal(url.pathname, "/art-studio/gallery");
  assert.equal(result.savesTo, want.label);
  assert.ok(!url.href.includes("agent-a1"), "no folder in the URL");
  const main = await run({ workdir: L.main }, studio);
  assert.equal(main.url.searchParams.get("edit"), "w-main");
  assert.equal(main.result.savesTo, "Main project");
});

test("studio_open without a workdir, or with one outside the project, opens a tab with no target", async () => {
  const root = makeTempDir("studio-open-plain-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const studio = { repoRoot: root };
  const none = await run({ route: "sprites" }, studio);
  assert.equal(none.url.searchParams.has("edit"), false);
  assert.equal("savesTo" in none.result, false);
  const outside = await run({ workdir: makeTempDir("studio-open-elsewhere-") }, studio);
  assert.equal(outside.url.searchParams.has("edit"), false, "never a guessed target");
  assert.equal(outside.result.editError, "WORKDIR_UNKNOWN");
  assert.equal(outside.result.opened, true, "display is unaffected");
  // A project without git has one root: its own folder resolves to it.
  const single = await run({ workdir: root }, studio);
  assert.equal(single.url.searchParams.get("edit"), "w-main");
});
