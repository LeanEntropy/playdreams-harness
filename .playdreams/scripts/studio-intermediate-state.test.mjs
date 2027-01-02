// intermediate-state (plan 2026-11-18 Task 15): the studio as it was before SHARED_STUDIO flipped,
// reproduced with `{ shared: false }` on a REAL git repository with real worktrees. A launch from B
// gets its own host lock and today's per-checkout paths, and a B caller still writes only into B
// (the write-root resolver never depended on where the studio lives). A release cut before Task 15
// shipped exactly this.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { JEN, mockCli, scenePng } from "./lib/art-gen-job-testkit.mjs";
import { gitWorktrees, snapshotTree } from "./lib/art-write-testkit.mjs";
import { CFG } from "./lib/sprite-studio-api-image-testkit.mjs";
import { createLocalInvoker } from "./playdreams-mcp/local-actions.mjs";
import { acquireHostLock, hostLockKey } from "./playdreams-mcp/studio-host-lock.mjs";
import { studioPaths } from "./playdreams-mcp/studio-paths.mjs";
import { paths, STORE_REL, storeRoot, studioRunRoot } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const off = { shared: false };
const GEN = { subject: "hero", prompt: "a hero", model: "gpt-image-2.5-flare", quality: "low" };
const records = (root) => [...loadIndex(root).records.values()].map((r) => r.file?.path);

/** The studio context a launch from `root` mounted while shared was off: its own store. */
function studioAt(root) {
  const store = storeRoot(root, off);
  mkdirSync(store, { recursive: true });
  initStore(store, { cwd: root });
  return {
    root: store,
    repoRoot: root,
    cfg: CFG,
    runStartedAt: "2026-11-19T00:00:00.000Z",
    runCli: mockCli(store).runCli,
  };
}

test("intermediate-state: a B launch gets its own host lock and today's paths", async () => {
  const L = gitWorktrees("t15-mid-");
  assert.equal(studioRunRoot(L.b, off), L.b);
  assert.equal(storeRoot(L.b, off), join(L.b, STORE_REL));
  assert.equal(studioPaths(L.b, off).hostFile, join(L.b, ".playdreams/var/state/studio/host.json"));
  assert.notEqual(hostLockKey(studioRunRoot(L.b, off)), hostLockKey(studioRunRoot(L.main, off)));
  const main = await acquireHostLock(studioRunRoot(L.main, off));
  const b = await acquireHostLock(studioRunRoot(L.b, off));
  try {
    assert.equal(main.held, true, "main hosts");
    assert.equal(b.held, true, "B hosts its own studio beside it");
  } finally {
    await b.release?.();
    await main.release?.();
  }
});

test("intermediate-state: a B caller writes only into B, from B's own studio and from main's", async () => {
  const L = gitWorktrees("t15-mid-w-");
  const mainBefore = snapshotTree(L.main, [".playdreams", ".claude"]);
  const env = { ...process.env, ...JEN };
  const call = (studio, name, args) =>
    createLocalInvoker(studio.repoRoot, { depsFor: () => ({ studio }), env })(name, args);
  for (const [studio, n] of [
    [studioAt(L.b), 1],
    [studioAt(L.main), 2],
  ]) {
    writeFileSync(join(L.b, "art", `r${n}.png`), scenePng(4, 4));
    const reg = await call(studio, "art_register", { path: `art/r${n}.png`, workdir: L.b });
    assert.ok(reg.artId, JSON.stringify(reg));
    const gen = await call(studio, "art_generate_image", {
      ...GEN,
      out: `art/g${n}.png`,
      workdir: L.b,
    });
    assert.equal(gen.ok, true, JSON.stringify(gen));
    for (const f of [`r${n}.png`, `g${n}.png`]) {
      assert.ok(records(L.b).includes(`art/${f}`), `${f} recorded in B`);
      assert.equal(existsSync(join(L.main, "art", f)), false, `${f} not in main`);
      assert.equal(existsSync(join(L.a, "art", f)), false, `${f} not in A`);
    }
    await assert.rejects(
      call(studio, "art_register", { path: `art/r${n}.png` }),
      (e) => e.code === "WORKDIR_REQUIRED",
    );
  }
  // Spend went to each launch's own ledger, as it did before the flip.
  for (const root of [L.b, L.main])
    assert.ok(readFileSync(paths(storeRoot(root, off)).ledgerEvents, "utf8").trim().length > 0);
  assert.deepEqual(snapshotTree(L.main, [".playdreams", ".claude"]), mainBefore, "main's art");
});
