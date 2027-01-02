// Cross-worktree reads and references (plan 2026-11-18 §9.4, Task 11): art_list then art_show by
// pathId of an asset that exists only in a linked worktree, art_show of one worktree's version of
// a canonical asset, art_lineage from a worktree-only record, artId calls as today, and a
// generation ref { pathId, sha256 } read from B while the output lands in A, naming nothing of B.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { generateJob } from "./art-gen-job.mjs";
import { resolveJobPlan } from "./art-gen-job-plan.mjs";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { mockCli } from "./lib/art-gen-job-testkit.mjs";
import { filesNaming, importScene, pid, sha } from "./lib/art-import-testkit.mjs";
import { snapshotTree } from "./lib/art-write-testkit.mjs";
import { CFG } from "./lib/sprite-studio-api-image-testkit.mjs";
import { STORE_DEPS } from "./lib/sprite-studio-take-fixture.mjs";
import { writeTestBudget } from "./lib/test-tmp.mjs";
import { ART_RECORD_ACTIONS } from "./playdreams-mcp/actions-art-records.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const tool = (name) => ART_RECORD_ACTIONS.find((a) => a.name === name);
const run = (s, name, args) => {
  const e = tool(name);
  const deps = { studio: { repoRoot: s.home } };
  e.validate?.(args, deps);
  return e.handler({ depth: 3, ...args }, deps, { via: "mcp" });
};
const JEN = { type: "agent", name: "jen", via: "mcp" };
const record = (root, rel, extra = {}) =>
  recordArt(root, { files: [join(root, rel)], origin: "generated", actor: JEN, ...extra }).artId;

test("art_list then art_show({ pathId }) of an asset that exists only in a worktree", async () => {
  const s = await importScene("art-inspect-");
  const list = run(s, "art_list", {});
  const item = list.untrusted.items.find((i) => i.path === "art/new.png");
  assert.ok(item, "the worktree-only asset is listed");
  assert.equal(item.artId, null);
  assert.equal(item.pathId, pid("art/new.png"));
  assert.equal(item.versionCount, 1);
  const shown = run(s, "art_show", { pathId: item.pathId }).untrusted;
  assert.equal(shown.path, "art/new.png");
  assert.equal(shown.current, null, "not in the primary tree");
  assert.equal(shown.versions.length, 1);
  const [v] = shown.versions;
  assert.equal(v.sha256, sha(s.b.N));
  assert.equal(v.kind, "added");
  assert.match(v.rev, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    v.copies.map((c) => [c.checkoutId, c.path]),
    [[s.target("w1").checkoutId, join(s.root("w1"), "art/new.png")]],
  );
  assert.equal(run(s, "art_show", { path: "art/new.png" }).untrusted.pathId, item.pathId);
});

test("art_show({ pathId, sha256 }) answers one worktree version of a canonical asset", async () => {
  const s = await importScene("art-inspect-");
  const w1 = s.root("w1");
  const artId = record(w1, "art/hero.png", {
    label: "hero v2",
    prompt: { user: "run", sent: "run" },
  });
  const all = run(s, "art_show", { pathId: pid("art/hero.png") }).untrusted;
  assert.equal(all.versionCount, 2);
  assert.equal(all.versions[0].sha256, sha(s.b.H1), "the default (primary) first");
  assert.equal(all.versions[0].default, true);
  const got = run(s, "art_show", { pathId: pid("art/hero.png"), sha256: sha(s.b.H2) }).untrusted;
  assert.equal(got.version.sha256, sha(s.b.H2));
  assert.equal(got.version.copies.length, 2, "w1 and w2 hold it");
  assert.equal(got.version.rev, s.revIn("w1", "art/hero.png", s.b.H2), "the serving copy's rev");
  assert.deepEqual(
    got.version.deps.map((d) => d.rel),
    ["art/hero.json", "art/hero.png.import"],
  );
  assert.equal(got.version.provenance.artId, artId, "the holding checkout's record");
  assert.equal(got.version.provenance.label, "hero v2");
  assert.equal("versions" in got, false);
});

test("art_lineage of a worktree-only record walks that checkout's registry", async () => {
  const s = await importScene("art-inspect-");
  const w1 = s.root("w1");
  const parent = record(w1, "art/hero.png");
  const child = record(w1, "art/new.png", { parents: [parent] });
  const r = run(s, "art_lineage", { pathId: pid("art/new.png") });
  assert.equal(r.artId, child);
  assert.equal(r.sha256, sha(s.b.N));
  assert.deepEqual(
    r.untrusted.parents.map((p) => p.artId),
    [parent],
  );
});

test("artId calls answer as today; selectors are exclusive", async () => {
  const s = await importScene("art-inspect-");
  const rec = [...loadIndex(s.home).records.values()].find((r) => r.file?.path === "art/hero.png");
  const shown = run(s, "art_show", { artId: rec.artId });
  assert.deepEqual(Object.keys(shown).sort(), [
    "artId",
    "location",
    "scan",
    "starred",
    "untrusted",
  ]);
  assert.equal(shown.untrusted.record.artId, rec.artId);
  const lin = run(s, "art_lineage", { artId: rec.artId });
  assert.deepEqual(Object.keys(lin).sort(), ["artId", "scan", "untrusted"]);
  const bad = (args) =>
    assert.throws(
      () => run(s, "art_show", args),
      (e) => e.code === "BAD_ARGS",
    );
  bad({});
  bad({ artId: rec.artId, pathId: pid("art/hero.png") });
  bad({ pathId: pid("art/hero.png"), path: "art/hero.png" });
  assert.throws(
    () => run(s, "art_show", { pathId: pid("art/none.png") }),
    (e) => e.code === "NOT_FOUND",
  );
});

test("generate in A with a ref that exists only in B: ref read, output in A, B untouched", async () => {
  const s = await importScene("art-inspect-");
  const store = join(s.home, STORE_REL);
  mkdirSync(store, { recursive: true });
  initStore(store, STORE_DEPS);
  writeTestBudget(s.home);
  const cli = mockCli(store);
  const studio = {
    root: store,
    repoRoot: s.home,
    cfg: CFG,
    runStartedAt: "2026-11-18T00:00:00.000Z",
  };
  const a = s.target("w2");
  const args = {
    subject: "gem",
    prompt: "a gem like this",
    model: "gpt-image-2.5-flare",
    quality: "low",
    out: "art/gem.png",
    refs: [{ role: "style", pathId: pid("art/new.png"), sha256: sha(s.b.N) }],
  };
  const w1Before = snapshotTree(s.root("w1"));
  const frozen = resolveJobPlan(args, { studio, target: a });
  const [ref] = frozen.plan.refs;
  assert.equal(ref.sha256, sha(s.b.N), "pinned by its bytes");
  assert.equal(ref.rel, "art/new.png");
  assert.equal("path" in ref, false, "no live path in the stored plan");
  assert.deepEqual(readFileSync(join(registryPaths(s.home).dir, ref.blob)), s.b.N, "a store blob");
  const out = await generateJob(studio, frozen.plan, frozen.planDigest, {
    idempotencyKey: "k-ref-b",
    actor: "agent:jen",
    approved: true,
    runCli: cli.runCli,
    target: a,
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(existsSync(join(s.root("w2"), "art/gem.png")), "the output landed in A");
  assert.equal(existsSync(join(s.root("w1"), "art/gem.png")), false);
  assert.equal(existsSync(join(s.home, "art/gem.png")), false);
  assert.deepEqual(snapshotTree(s.root("w1")), w1Before, "B is byte-identical");
  assert.deepEqual(filesNaming(s.root("w2"), s.root("w1")), [], "no file in A names B's root");
  const bad = {
    ...args,
    refs: [{ role: "style", pathId: pid("art/new.png"), sha256: "0".repeat(64) }],
  };
  assert.throws(
    () => resolveJobPlan(bad, { studio, target: a }),
    (e) => e.code === "NOT_FOUND",
  );
});
