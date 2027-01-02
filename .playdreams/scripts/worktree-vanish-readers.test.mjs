// A worktree can vanish at any moment (owner rule, plan 2026-11-18; Task 15 with SHARED_STUDIO on):
// every reader drops it without an error, and an import whose source or target goes mid-operation
// is refused with nothing written. A settled fake-git scene (lib/art-import-testkit.mjs): main holds
// hero (H1); w1 holds hero H2 plus a worktree-only new.png; w2 holds hero H2. Then w1 is deleted.
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkoutLabel } from "./art-checkout-labels.mjs";
import { importVersion } from "./art-import-version.mjs";
import { refreshIndex } from "./art-index-refresh.mjs";
import { harvestCheckouts } from "./art-provenance-harvest.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { call, settleIndex } from "./lib/art-gallery-testkit.mjs";
import { importScene, pid, sha } from "./lib/art-import-testkit.mjs";
import { listCheckouts } from "./lib/art-project.mjs";
import { snapshotTree } from "./lib/art-write-testkit.mjs";
import { ART_RECORD_ACTIONS } from "./playdreams-mcp/actions-art-records.mjs";
import { ignoredStoreDeps } from "./playdreams-mcp/studio-testkit.mjs";
import { spriteStudioContext } from "./sprite-studio-mount.mjs";

const NEW = "art/new.png";
const tool = (name) => ART_RECORD_ACTIONS.find((a) => a.name === name);
const run = (deps, name, args) => {
  tool(name).validate?.(args, deps);
  return tool(name).handler({ depth: 3, ...args }, deps, { via: "mcp" });
};

/** The scene with w1 deleted; `w1` is its checkout as discovered while it existed. */
async function scene(prefix) {
  const s = await importScene(prefix);
  const w1 = listCheckouts(s.home, { runGit: s.runGit }).checkouts.find(
    (c) => c.root === s.roots.w1,
  );
  // The studio a session in w2 mounts: the home (one studio per repository).
  const studio = spriteStudioContext({ root: s.roots.w2, storeDeps: ignoredStoreDeps });
  return { s, w1, deps: { studio } };
}

test("readers drop a deleted worktree without errors: gallery, art_list/art_show, index, labels, harvest", async () => {
  const { s, w1, deps } = await scene("t15-vanish-read-");
  assert.equal(deps.studio.repoRoot, s.home, "a mount from w2 reads the home's registry");
  assert.ok(
    run(deps, "art_show", { pathId: pid(NEW) }).untrusted,
    "w1's worktree-only asset is shown while w1 exists",
  );
  assert.ok(
    run(deps, "art_list", {}).untrusted.items.some((i) => i.path === NEW),
    "and listed",
  );
  rmSync(s.roots.w1, { recursive: true, force: true });
  const ctx = s.ctxFor(s.home);

  // Before any settle: every route answers, none throws.
  const list = await call(ctx, "GET", "gallery?versions=1&sort=path");
  assert.equal(list.status, 200, list.body);
  const asset = await call(ctx, "GET", `gallery/asset/${pid("art/hero.png")}`);
  assert.equal(asset.status, 200, asset.body);
  const targets = await call(ctx, "GET", "gallery/targets");
  assert.equal(targets.status, 200, targets.body);
  assert.equal(
    targets.json.targets.some((t) => t.checkoutId === w1.id),
    false,
    "never offered as a target",
  );
  assert.ok(Array.isArray(run(deps, "art_list", {}).untrusted?.items ?? []));

  // Index refresh: no throw, and once settled w1's versions are gone.
  assert.doesNotThrow(() => refreshIndex(s.home, { jobs: s.jobs }));
  refreshArt(s.home, { budgetMs: 20000 });
  await settleIndex(s.home, s.jobs);
  const after = await call(ctx, "GET", "gallery?versions=1&sort=path");
  assert.equal(after.status, 200);
  assert.equal(
    after.json.items.some((i) => i.path === NEW),
    false,
    "the worktree-only asset left with its worktree",
  );
  assert.equal((await call(ctx, "GET", `gallery/asset/${pid(NEW)}`)).status, 404);
  const hero = (await call(ctx, "GET", `gallery/asset/${pid("art/hero.png")}`)).json;
  for (const v of hero.versions)
    assert.equal(JSON.stringify(v).includes(s.roots.w1), false, "no copy in the deleted worktree");
  const items = run(deps, "art_list", {}).untrusted?.items ?? [];
  assert.equal(
    items.some((i) => i.path === NEW),
    false,
  );
  assert.throws(
    () => run(deps, "art_show", { pathId: pid(NEW) }),
    (e) => e.code === "NOT_FOUND",
  );
  const shown = run(deps, "art_show", { pathId: pid("art/hero.png") }).untrusted;
  assert.equal(shown.versionCount, 2, "main's H1 and w2's H2 remain");

  // Labels and harvest of the stale checkout: an answer, never a throw.
  assert.doesNotThrow(() => checkoutLabel(s.home, w1, { runGitSync: () => "" }));
  assert.equal(harvestCheckouts(s.home, [w1]).added ?? 0, 0);
});

test("import: a source deleted mid-operation, or a target deleted after it resolved, writes nothing", async () => {
  const { s } = await scene("t15-vanish-imp-");
  const rev = s.revIn("w1", NEW, s.b.N);
  const req = { pathId: pid(NEW), sha256: sha(s.b.N), rev };
  const w2 = s.target("w2");
  const main = s.target("main");
  const before = [snapshotTree(s.home, [".playdreams"]), snapshotTree(s.roots.w2)];
  rmSync(s.roots.w1, { recursive: true, force: true }); // the source goes after inspection
  for (const t of [w2, main])
    assert.throws(
      () => importVersion(s.home, t, req),
      (e) => ["NOT_FOUND", "CHANGED"].includes(e.code),
    );
  assert.deepEqual([snapshotTree(s.home, [".playdreams"]), snapshotTree(s.roots.w2)], before);
  // The target goes after it was resolved (a hero H2 copy from w2 into... w2 itself is gone).
  const heroReq = {
    pathId: pid("art/hero.png"),
    sha256: sha(s.b.H1),
    rev: s.revIn("main", "art/hero.png", s.b.H1),
  };
  rmSync(s.roots.w2, { recursive: true, force: true });
  assert.throws(
    () => importVersion(s.home, w2, heroReq),
    (e) => ["PATH_ESCAPE", "WORKDIR_UNKNOWN"].includes(e.code),
  );
  assert.equal(existsSync(s.roots.w2), false, "the vanished target was not recreated");
  assert.equal(existsSync(join(s.roots.w2, "art")), false);
  assert.deepEqual(snapshotTree(s.home, [".playdreams"]), before[0], "nothing fell back to main");
});
