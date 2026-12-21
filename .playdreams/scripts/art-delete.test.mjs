// D1 (plan 2026-11-20 §7): the delete plan, the crash-safe move into the trash, rollback recovery
// at every injected crash point, the registry `deleted` event, and one real-git checkout case.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deleteAsset, listTrash, planDelete, recoverTrash, restoreTrash } from "./art-delete.mjs";
import { queryGallery } from "./art-gallery-query.mjs";
import { loadIndex, readEvents } from "./art-registry.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { HARNESS_GITIGNORE_LINES } from "./install-into.mjs";
import {
  faultyFs,
  HERO,
  nth,
  project,
  put,
  SKETCH,
  sha,
  shaAt,
  slash,
  trashRoot,
  unpairedDeletes,
} from "./lib/art-delete-testkit.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ART_RECORD_ACTIONS } from "./playdreams-mcp/actions-art-records.mjs";

const HERO_FILES = [HERO, `${HERO}.import`, "Game/art/hero.sheet.json"];
const rels = (plan) => plan.files.map((f) => f.rel);
const snap = (root) => Object.fromEntries(HERO_FILES.map((r) => [r, shaAt(root, r)]));
const trashFiles = (root) => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : [])
      if (e.isDirectory()) walk(join(d, e.name));
      else if (slash(join(d, e.name)).includes("/files/")) out.push(join(d, e.name));
  };
  walk(trashRoot(root));
  return out;
};

test("the plan lists the file, .import, .meta and harness sidecars, never an authored .tres", () => {
  const p = project();
  const hero = planDelete(p.target, p.hero);
  assert.deepEqual(rels(hero), HERO_FILES);
  assert.ok(!rels(hero).some((r) => r.endsWith(".tres")));
  assert.equal(hero.artId, p.hero.artId);
  assert.deepEqual(hero.refusals, []);
  const sketch = planDelete(p.target, p.sketch);
  assert.deepEqual(rels(sketch), [SKETCH, "art/wip/sketch.neutral.json", `${SKETCH}.meta`]);
  assert.equal(sketch.inGame, false);
  assert.ok(sketch.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes > 0));
});

test("a stale sha, a branch-only version and a studio-store file are refused untouched", () => {
  const p = project();
  const stale = planDelete(p.target, { rel: HERO, sha256: "0".repeat(64) });
  assert.equal(stale.refusals[0].code, "STALE");
  assert.throws(() => deleteAsset(p.root, p.target, stale, { confirmInBuild: true }), {
    code: "STALE",
  });
  assert.equal(shaAt(p.root, HERO), p.hero.sha256);
  const branch = planDelete(p.target, p.hero, { branchOnly: true });
  assert.equal(branch.refusals[0].code, "BRANCH_ONLY");
  put(p.root, ".playdreams/var/jen/sprite-studio/c/t.png", "x");
  const store = planDelete(p.target, {
    rel: ".playdreams/var/jen/sprite-studio/c/t.png",
    sha256: sha("x"),
  });
  assert.equal(store.refusals[0].code, "STORE_OWNED");
  assert.deepEqual(trashFiles(p.root), []);
});

test("in game without confirmInBuild is refused with the usages; with it, the trash holds it", () => {
  const p = project();
  const plan = planDelete(p.target, p.hero);
  assert.equal(plan.inGame, true);
  assert.deepEqual(
    plan.usages.map((u) => `${u.file}:${u.line}`),
    ["Game/art/hero.tres:2", "Game/scenes/main.tscn:3"],
  );
  assert.throws(
    () => deleteAsset(p.root, p.target, plan, {}),
    (e) => e.code === "IN_BUILD_CONFIRM_REQUIRED" && e.inGame === true && e.usages.length === 2,
  );
  assert.equal(shaAt(p.root, HERO), p.hero.sha256);
  const actor = { type: "human", name: "owner", via: "test" };
  const r = deleteAsset(p.root, p.target, plan, { confirmInBuild: true, actor });
  assert.deepEqual(
    r.files.map((f) => f.rel),
    HERO_FILES,
  );
  for (const rel of HERO_FILES) assert.equal(shaAt(p.root, rel), null, rel);
  assert.ok(fs.existsSync(join(p.root, "Game/art/hero.tres")), "authored metadata stays");
  const dir = join(trashRoot(p.root), r.trashId);
  const m = JSON.parse(fs.readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.equal(m.state, "done");
  assert.equal(m.trashId, r.trashId);
  assert.equal(m.checkoutId, "w-main");
  assert.equal(m.checkoutLabel, "Main project");
  assert.deepEqual(m.actor, actor);
  assert.equal(m.inGame, true);
  assert.equal(m.usages.length, 2);
  assert.equal(m.files[0].bytes, p.hero.bytes.length);
  assert.equal(shaAt(join(dir, "files"), HERO), p.hero.sha256);
  const journal = fs.readFileSync(join(dir, "journal.jsonl"), "utf8").trim().split("\n");
  assert.equal(journal.filter((l) => JSON.parse(l).op === "moved").length, 3);
  const ev = readEvents(p.root).events.find((e) => e.type === "deleted");
  assert.deepEqual(
    { artId: ev.artId, path: ev.path, sha256: ev.sha256, trashId: ev.trashId, actor: ev.actor },
    { artId: p.hero.artId, path: HERO, sha256: p.hero.sha256, trashId: r.trashId, actor },
  );
});

test("a cross-volume move copies, verifies and unlinks (rename fails with EXDEV)", () => {
  const p = project();
  const fsLike = faultyFs({ exdev: (_s, d) => slash(d).includes("/files/") });
  const r = deleteAsset(p.root, p.target, planDelete(p.target, p.sketch), { fsLike });
  assert.equal(shaAt(p.root, SKETCH), null);
  assert.equal(shaAt(join(trashRoot(p.root), r.trashId, "files"), SKETCH), p.sketch.sha256);
});

test("a deleted record is hidden from the Gallery, art_show still returns it, restore clears it", async () => {
  const p = project();
  const { trashId } = deleteAsset(p.root, p.target, planDelete(p.target, p.sketch));
  const { records } = loadIndex(p.root);
  assert.equal(records.get(p.sketch.artId).deleted.trashId, trashId);
  const ids = queryGallery(records, {}, {}).items.map((i) => i.artId);
  assert.ok(!ids.includes(p.sketch.artId));
  assert.ok(ids.includes(p.hero.artId));
  const show = ART_RECORD_ACTIONS.find((a) => a.name === "art_show");
  const out = await show.handler({ artId: p.sketch.artId }, { studio: { repoRoot: p.root } });
  assert.match(JSON.stringify(out), new RegExp(trashId));
  restoreTrash(p.root, trashId, null);
  assert.equal(loadIndex(p.root).records.get(p.sketch.artId).deleted, null);
  assert.equal(shaAt(p.root, SKETCH), p.sketch.sha256);
});

const CRASHES = {
  "before the manifest fsync": nth(
    1,
    (op, _a, _n, path) => op === "fsyncSync" && path.includes("manifest"),
  ),
  "after the first of three moves": nth(
    2,
    (op, a) => op === "renameSync" && slash(a[1]).includes("/files/"),
  ),
  "after every move, before the registry event": (op, a) =>
    op === "appendFileSync" && slash(a[0]).endsWith("events.jsonl"),
  "after the event, before done": nth(
    2,
    (op, a) => op === "renameSync" && slash(a[1]).endsWith("manifest.json"),
  ),
};

for (const [name, crash] of Object.entries(CRASHES))
  test(`crash ${name}: recovery rolls back and the asset is whole`, () => {
    const p = project();
    const before = snap(p.root);
    const fsLike = faultyFs({ crash });
    const plan = planDelete(p.target, p.hero);
    assert.throws(() => deleteAsset(p.root, p.target, plan, { confirmInBuild: true, fsLike }), {
      code: "INTERRUPTED",
    });
    assert.ok(fsLike.state.crashed, "the injected crash fired");
    const out = recoverTrash(p.root);
    assert.equal(out.length, 1);
    assert.equal(out[0].outcome, "rolled-back", out[0].detail);
    assert.deepEqual(snap(p.root), before);
    const types = readEvents(p.root).events.map((e) => e.type);
    if (name.includes("after the event"))
      assert.ok(types.includes("deleted") && types.includes("restored"));
    else assert.ok(!types.includes("deleted"));
    assert.deepEqual(unpairedDeletes(p.root), []);
    assert.deepEqual(trashFiles(p.root), []);
    assert.deepEqual(listTrash(p.root).entries, []);
    assert.deepEqual(recoverTrash(p.root), [], "recovery is idempotent");
  });

test("crash during a cross-volume copy (torn bytes): the partial copy is removed", () => {
  const p = project();
  const before = snap(p.root);
  const fsLike = faultyFs({
    exdev: (_s, d) => slash(d).includes("/files/"),
    crash: nth(1, (op, _a, _n, path) => op === "writeSync" && path.includes("/files/")),
  });
  assert.throws(
    () =>
      deleteAsset(p.root, p.target, planDelete(p.target, p.hero), { confirmInBuild: true, fsLike }),
    { code: "INTERRUPTED" },
  );
  assert.equal(trashFiles(p.root).length, 1, "the torn copy is on disk before recovery");
  assert.equal(recoverTrash(p.root)[0].outcome, "rolled-back");
  assert.deepEqual(snap(p.root), before);
  assert.deepEqual(trashFiles(p.root), []);
});

test("a transient failure rolls back in-process; a file in neither place is stuck", () => {
  const p = project();
  const before = snap(p.root);
  const crash = nth(2, (op, a) => op === "renameSync" && slash(a[1]).includes("/files/"));
  const plan = planDelete(p.target, p.hero);
  assert.throws(
    () =>
      deleteAsset(p.root, p.target, plan, {
        confirmInBuild: true,
        fsLike: faultyFs({ crash, transient: true }),
      }),
    (e) => e.code === "INTERRUPTED" && /did not happen/.test(e.message),
  );
  assert.deepEqual(snap(p.root), before, "whole without a separate recovery");
  const fsLike = faultyFs({
    crash: nth(2, (op, a) => op === "renameSync" && slash(a[1]).includes("/files/")),
  });
  let trashId = null;
  try {
    deleteAsset(p.root, p.target, plan, { confirmInBuild: true, fsLike });
  } catch (e) {
    trashId = e.trashId;
  }
  fs.rmSync(join(trashRoot(p.root), trashId, "files", HERO));
  const out = recoverTrash(p.root);
  assert.equal(out[0].outcome, "stuck");
  assert.match(out[0].detail, /hero\.png/);
  assert.equal(
    shaAt(p.root, `${HERO}.import`),
    before[`${HERO}.import`],
    "nothing else is guessed",
  );
});

test("real git: a version only in worktree B is refused for target A; restore needs --workdir once B is gone", () => {
  const base = fs.realpathSync.native(makeTempDir("d1-git-"));
  const g = (cwd, ...args) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const home = join(base, "main");
  fs.mkdirSync(home);
  g(home, "init", "-q", "-b", "main");
  g(home, "config", "user.email", "t@example.com");
  g(home, "config", "user.name", "T");
  put(home, ".gitignore", `${HARNESS_GITIGNORE_LINES.join("\n")}\n`);
  put(home, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }));
  g(home, "add", "-A");
  g(home, "commit", "-q", "-m", "init");
  const wt = join(base, "wt-b");
  g(home, "worktree", "add", "-q", "-b", "agent-b", wt);
  const bytes = Buffer.from("only in b");
  put(wt, "art/only-b.png", bytes);
  const sel = { rel: "art/only-b.png", sha256: sha(bytes) };
  const a = resolveWriteTarget(home, { workdir: home });
  const planA = planDelete(a, sel);
  assert.equal(planA.refusals[0].code, "NOT_IN_TARGET");
  assert.match(planA.refusals[0].message, /another checkout; switch the edit target/);
  assert.throws(() => deleteAsset(home, a, planA, {}), { code: "NOT_IN_TARGET" });
  assert.equal(shaAt(wt, sel.rel), sel.sha256, "B untouched");
  const b = resolveWriteTarget(home, { workdir: wt });
  const { trashId } = deleteAsset(home, b, planDelete(b, sel));
  assert.equal(shaAt(wt, sel.rel), null);
  assert.ok(
    fs.existsSync(join(trashRoot(home), trashId, "manifest.json")),
    "the trash is the home's",
  );
  assert.equal(readEvents(wt).events.filter((e) => e.type === "deleted").length, 1, "B's registry");
  g(home, "worktree", "remove", "--force", wt);
  assert.throws(() => restoreTrash(home, trashId, null), { code: "CHECKOUT_GONE" });
  restoreTrash(home, trashId, a);
  assert.equal(shaAt(home, sel.rel), sel.sha256);
});
