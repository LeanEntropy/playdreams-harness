// A worktree can vanish at any moment, also while a Studio tab targets it (owner rule, plan
// 2026-11-18 §10, Task 12): the next write is refused cleanly (the page then re-opens the picker,
// gallery-target.test.mjs), nothing falls back to the primary tree, nothing is written anywhere,
// and gallery/targets never offers the vanished checkout. Real git worktrees in a temp repo.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createGitJobs } from "./art-index-jobs.mjs";
import { setIndexJobs } from "./art-index-refresh.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { requestTarget, resolveWriteTarget } from "./art-write-root.mjs";
import { call, settleIndex } from "./lib/art-gallery-testkit.mjs";
import { gitWorktrees, snapshotTree } from "./lib/art-write-testkit.mjs";
import { PORT, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { ACTIONS, invoke } from "./playdreams-mcp/action-registry.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

test("a tab whose target worktree was deleted is refused, writes nothing, and is not offered again", async () => {
  const W = gitWorktrees("edit-vanish-");
  const id = resolveWriteTarget(W.main, { workdir: W.a }).checkoutId;
  // The gallery's checkout list is the index's (stored); settle it while A exists.
  refreshArt(W.main, { budgetMs: 20000 });
  const jobs = createGitJobs({ timeoutMs: 5000 });
  setIndexJobs(jobs);
  await settleIndex(W.main, jobs);
  const before = await call(
    { repoRoot: W.main, port: PORT, token: TOKEN },
    "GET",
    "gallery/targets",
  );
  assert.ok(
    before.json.targets.some((t) => t.checkoutId === id),
    "offered while it exists",
  );

  rmSync(W.a, { recursive: true, force: true }); // deleted by hand: git still lists it, prunable
  const mainBefore = snapshotTree(W.main, [".git"]);
  const refused = (e) => e?.code === "WORKDIR_UNKNOWN" && !/w-main/.test(e.message);
  assert.throws(() => resolveWriteTarget(W.main, { editTarget: id }), refused);
  const req = { headers: { "x-pd-edit-target": id } };
  assert.throws(() => requestTarget(req, { repoRoot: W.main }, { required: true }), refused);

  // A checkout-class page action: refused before its handler, never run against main.
  let ran = 0;
  const actions = ACTIONS.filter((e) => e.name === "art_approve_take").map((e) => {
    const { validate: _v, resolve: _r, ...rest } = e;
    return { ...rest, handler: () => ++ran };
  });
  const deps = { studio: { root: join(W.main, STORE_REL), repoRoot: W.main } };
  const approvals = {
    confirm: async () => ({ status: "approved" }),
    check: async () => ({ status: "approved" }),
  };
  const args = { characterId: "goblin", actionId: "walk", takeId: "t-001", rev: 1 };
  await assert.rejects(
    invoke(
      "art_approve_take",
      args,
      { via: "ui", editTarget: id, pageKey: "k" },
      { actions, deps, approvals },
    ),
    (e) => e.code === "WORKDIR_UNKNOWN",
  );
  assert.equal(ran, 0, "the handler never ran");
  assert.deepEqual(
    snapshotTree(W.main, [".git"]),
    mainBefore,
    "nothing written in the primary tree",
  );

  const after = await call(
    { repoRoot: W.main, port: PORT, token: TOKEN },
    "GET",
    "gallery/targets",
  );
  assert.equal(after.status, 200);
  assert.equal(
    after.json.targets.some((t) => t.checkoutId === id),
    false,
    "a vanished worktree is never offered",
  );
  assert.ok(
    after.json.targets.some((t) => t.primary),
    "the rest still are",
  );
});
