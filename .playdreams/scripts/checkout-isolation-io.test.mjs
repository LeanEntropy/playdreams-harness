// Per-checkout isolation at the edges, Task 13 follow-up (plan 2026-11-18 §9.6): a generated take's
// job freezes its checkout and auto-selects there; MCP take reads with workdir answer as that
// checkout (its clean set and If-Match rev); the export CLI works in its cwd's checkout.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { worktreeLayout } from "./lib/art-write-testkit.mjs";
import { A_ID, checkout, ifMatch, steps } from "./lib/checkout-selection-fixture.mjs";
import { importFixtureTake, NOW, STORE_DEPS } from "./lib/sprite-studio-take-fixture.mjs";
import {
  deps,
  IDS,
  reserveOne,
  SUBMIT_OPTS,
  store,
  stubProvider,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ART_TEST_ACTIONS } from "./playdreams-mcp/actions-art-test.mjs";
import { jobCheckout, sheetFiles } from "./sprite-studio-checkout-state.mjs";
import { exportTarget, RUNNERS } from "./sprite-studio-export.mjs";
import { defaultImportFn } from "./sprite-studio-generate-run.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { recleanTake } from "./sprite-studio-reclean.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";
import { takeOpts } from "./sprite-studio-take-plan.mjs";
import { advanceTake, readTakeJob, submitTake } from "./sprite-studio-take-run.mjs";

const succeeded = () => ({
  state: "succeeded",
  billing: { status: "charged", usd: null },
  error: null,
  raw: { url: "u" },
});

test("a generated take's job freezes its checkout; the import auto-selects there, not in main", async () => {
  const root = store("co-iso-job-");
  const A = checkout(A_ID);
  const co = jobCheckout(root, A);
  assert.deepEqual(co, { checkoutId: A_ID, root: A.root });
  assert.equal(jobCheckout(root, { checkoutId: "w-main", root: A.root }), null);
  assert.equal(jobCheckout(root, undefined), null);
  const plan = { characterId: "c", actionId: "a", cond: {} };
  assert.deepEqual(takeOpts({}, plan, { checkout: co }).checkout, co);
  assert.equal("checkout" in takeOpts({}, plan, {}), false, "main jobs record nothing new");

  const provider = stubProvider({ poll: succeeded });
  const seen = [];
  const importFn = async (_r, _ids, info) => {
    seen.push(info.target);
    return { ok: true };
  };
  reserveOne(root);
  await submitTake(root, IDS, { ...SUBMIT_OPTS, checkout: co }, deps(provider));
  assert.deepEqual(readTakeJob(root, IDS).checkout, co);
  await advanceTake(root, IDS, deps(provider, { importFn }));
  assert.deepEqual(seen, [co], "the import is told the job's checkout");

  const other = store("co-iso-job-main-");
  reserveOne(other);
  await submitTake(other, IDS, SUBMIT_OPTS, deps(provider));
  await advanceTake(other, IDS, deps(provider, { importFn }));
  assert.equal(seen[1], undefined, "a job with no checkout imports for main, as before");
});

test("a generated take whose checkout vanished is refused before extraction", async () => {
  const root = store("co-iso-job-gone-");
  const A = checkout(A_ID);
  rmSync(A.root, { recursive: true, force: true });
  await assert.rejects(
    defaultImportFn(root, IDS, { clipPath: join(root, "nope.mp4"), target: jobCheckout(root, A) }),
    (e) => e.code === "WORKDIR_UNKNOWN",
  );
  assert.equal(existsSync(paths(root).frameSetDir(...Object.values(IDS), "raw")), false);
});

// A store in the primary tree of a hand-built worktree layout (no real git: an injected runGit).
function layout(prefix) {
  const L = worktreeLayout(prefix);
  const root = join(L.main, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, STORE_DEPS);
  importFixtureTake(root, { count: 7, size: 32 });
  importFixtureTake(root, { count: 7, size: 24 });
  const opts = { runGit: L.runGit };
  const A = resolveWriteTarget(L.main, { workdir: L.a }, opts);
  return { L, root, A, opts };
}

test("MCP take reads with workdir answer as that checkout: its clean set and its If-Match rev", () => {
  const { L, root, A, opts } = layout("co-iso-mcp-");
  for (const s of steps(root, A, "walk", "t-001", [1, 2]).slice(0, 2)) s();
  const at = () => ({ ifMatchRev: ifMatch(root, "walk", A), now: NOW, target: A });
  const take = { characterId: "hero", actionId: "walk", takeId: "t-001" };
  recleanTake(root, { ...take, key: { r: 255, g: 0, b: 255, tolerance: 30 }, maxdim: 16, ...at() });
  const studio = { root, repoRoot: L.main };
  const call = (name, args) =>
    ART_TEST_ACTIONS.find((e) => e.name === name).handler(args, { studio, writeRootOpts: opts });

  const seamA = call("art_test_seam", { ...take, workdir: L.a });
  assert.equal(seamA.rev, ifMatch(root, "walk", A));
  const alphaA = call("art_test_alpha", { ...take, workdir: L.a });
  assert.equal(alphaA.rev, ifMatch(root, "walk", A));
  // The rev it reported is the one a write in A needs: no REVISION_CONFLICT round trip.
  approveClean(root, { ...take, ifMatchRev: alphaA.rev, now: NOW, target: A });

  const seamMain = call("art_test_seam", take);
  assert.equal("rev" in seamMain, false, "without workdir the read answers as before");
  assert.notDeepEqual(seamMain.loop, seamA.loop, "main reads the shared clean set, A its own");
  assert.equal(call("art_test_seam", { ...take, workdir: L.main }).rev, ifMatch(root, "walk"));
  assert.throws(
    () => call("art_test_alpha", { ...take, workdir: L.pruned }),
    (e) => e.code === "WORKDIR_UNKNOWN",
  );
});

test("the export CLI uses its cwd checkout's state, never main's", () => {
  const { L, root, A, opts } = layout("co-iso-cli-");
  const target = exportTarget({ repoRoot: L.a, cwd: join(L.a), ...opts });
  assert.equal(target.checkoutId, A.checkoutId);
  for (const s of steps(root, A, "walk", "t-001", [1, 2, 3]).slice(0, 3)) s();
  const out = RUNNERS.sheet({
    root,
    repoRoot: L.main,
    characterId: "hero",
    actionId: "walk",
    target,
  });
  assert.equal(out.image, sheetFiles(root, "hero", "walk", A.checkoutId).image);
  assert.ok(existsSync(out.image));
  assert.equal(existsSync(paths(root).sheetImage("hero", "walk")), false, "main has no sheet");
  assert.equal(exportTarget({ repoRoot: L.main, repo: L.main, ...opts }).checkoutId, "w-main");
  assert.throws(
    () => exportTarget({ repoRoot: L.main, cwd: makeTempDir("co-iso-out-"), ...opts }),
    (e) => e.code === "WORKDIR_UNKNOWN",
  );
});
