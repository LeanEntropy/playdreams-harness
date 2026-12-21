import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildRecord, parseArgs, resultsVerdict, run } from "./feature-checks.mjs";
import { FID, makeProject } from "./lib/feature-checks-fixture.mjs";
import { readContract } from "./lib/feature-contract-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const gutCheck = (regression) => ({
  id: "lily.scale",
  kind: "gut",
  required: true,
  target: "tests/unit/test_streak.gd::test_the_lily_never_scales",
  clauses: ["R1.1"],
  ...(regression ? { regression } : {}),
});

const git = (root, ...args) =>
  execFileSync(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.hooksPath=", ...args],
    { windowsHide: true, cwd: root, encoding: "utf8" },
  ).trim();

/** A git repo whose first commit is the "bad" revision; the contract names it as badRevision. */
function repo() {
  const root = makeProject({ checks: [gutCheck()] });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "bad");
  const sha = git(root, "rev-parse", "HEAD");
  const p = path.join(root, `docs/features/${FID}.contract.json`);
  const c = JSON.parse(readFileSync(p, "utf8"));
  c.checks[0].regression = { badRevision: sha, provenFailing: null };
  writeFileSync(p, JSON.stringify(c, null, 2));
  // the CURRENT check file differs from the bad revision's: the overlay must carry it
  writeFileSync(
    path.join(root, "Game/tests/unit/test_streak.gd"),
    "extends GutTest\n\nfunc test_the_lily_never_scales():\n\tassert_true(false)\n",
  );
  return { root, sha };
}

const prove = (root, sha, runSmokeFn, tmpRoot) =>
  run(["prove-fails", "--feature", FID, "--check", "lily.scale", "--bad", sha, "--root", root], {
    inject: { runSmokeFn, tmpRoot, engine: "godot", events: [], godotBin: "godot" },
  });

const worktrees = (root) => git(root, "worktree", "list").split("\n").filter(Boolean).length;

test("prove-fails: a failing check on the bad revision records provenFailing (current test overlaid)", async () => {
  const { root, sha } = repo();
  const tmp = makeTempDir("pd-prove-tmp-");
  let seen = null;
  const r = await prove(
    root,
    sha,
    async ({ projectDir, testPathOrDir }) => {
      seen = readFileSync(path.join(projectDir, testPathOrDir.replace("res://", "")), "utf8");
      return { status: "ran", ok: false, exitCode: 1, errorCount: 1 };
    },
    tmp,
  );
  assert.equal(r.code, 0, r.err);
  assert.match(seen, /assert_true\(false\)/);
  const pf = readContract(root, FID).checks[0].regression.provenFailing;
  assert.equal(pf.rev, sha);
  assert.match(pf.resultDigest, /^[0-9a-f]{64}$/);
  assert.equal(worktrees(root), 1);
  assert.deepEqual(readdirSync(tmp), []);
});

test("prove-fails: a check that PASSES on the bad revision is refused and nothing is recorded", async () => {
  const { root, sha } = repo();
  const r = await prove(
    root,
    sha,
    async () => ({ status: "ran", ok: true }),
    makeTempDir("pd-prove-tmp-"),
  );
  assert.equal(r.code, 1);
  assert.match(r.err, /PASSES on the bad revision/);
  assert.equal(readContract(root, FID).checks[0].regression.provenFailing, null);
});

test("prove-fails: the temp worktree is removed when the check run throws", async () => {
  const { root, sha } = repo();
  const tmp = makeTempDir("pd-prove-tmp-");
  const r = await prove(
    root,
    sha,
    async () => {
      throw new Error("runner exploded");
    },
    tmp,
  );
  assert.notEqual(r.code, 0);
  assert.equal(worktrees(root), 1);
  assert.deepEqual(readdirSync(tmp), []);
});

// Git for Windows' `worktree remove --force` deletes THROUGH a junction (probed on 2.45.2): a link
// the check run left in the temp worktree must be unlinked first, never followed.
test("prove-fails: a junction left in the temp worktree is unlinked, its target survives", async () => {
  const { root, sha } = repo();
  const tmp = makeTempDir("pd-prove-tmp-");
  const data = path.join(makeTempDir("pd-prove-data-"), "main-data");
  mkdirSync(data);
  writeFileSync(path.join(data, "keep.txt"), "main checkout data\n");
  const r = await prove(
    root,
    sha,
    async ({ projectDir }) => {
      mkdirSync(path.join(projectDir, ".godot"), { recursive: true });
      symlinkSync(data, path.join(projectDir, ".godot", "junc"), "junction");
      symlinkSync(data, path.join(projectDir, "link"), "junction");
      return { status: "ran", ok: false, exitCode: 1, errorCount: 1 };
    },
    tmp,
  );
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(path.join(data, "keep.txt")), "the linked data survives");
  assert.equal(worktrees(root), 1);
  assert.deepEqual(readdirSync(tmp), []);
});

test("prove-fails refuses a revision other than the declared badRevision, and an unverifiable run", async () => {
  const { root, sha } = repo();
  const other = await prove(root, "deadbeef", async () => ({ status: "ran", ok: false }));
  assert.match(other.err, /not the check's declared badRevision/);
  const unv = await prove(
    root,
    sha,
    async () => ({ status: "godot_missing", ok: false }),
    makeTempDir("pd-prove-tmp-"),
  );
  assert.equal(unv.code, 2);
});

test("run: gut results map pass / fail / unverifiable from the GUT runner", async () => {
  const root = makeProject({ checks: [gutCheck()] });
  const go = (smoke) =>
    run(["run", "--feature", FID, "--root", root, "--no-record"], {
      inject: {
        runSmokeFn: smoke,
        engine: "godot",
        events: [],
        projectDir: path.join(root, "Game"),
      },
    });
  assert.equal((await go(async () => ({ ok: true, status: "ran" }))).code, 0);
  assert.equal((await go(async () => ({ ok: false, status: "ran", exitCode: 1 }))).code, 1);
  assert.equal((await go(async () => ({ ok: false, status: "gut_missing" }))).code, 2);
});

test("run: on a non-Godot engine every check is unsupported -> unverifiable", async () => {
  const root = makeProject({ engine: "unity", checks: [gutCheck()] });
  const r = await run(["run", "--feature", FID, "--root", root, "--no-record"], {
    inject: { engine: "unity", events: [] },
  });
  assert.equal(r.code, 2);
  assert.match(r.out, /unsupported: unity/);
});

test("args, verdict and record shape", () => {
  assert.throws(() => parseArgs(["run"]), /needs --feature/);
  assert.throws(() => parseArgs(["prove-fails", "--feature", FID]), /--check <cid> and --bad/);
  assert.throws(() => parseArgs(["run", "--feature", "../x"]), /feature id/);
  assert.equal(resultsVerdict([]).status, "unverifiable");
  const rs = [
    { check: "a", status: "pass" },
    { check: "b", status: "unverifiable", reason: "r" },
  ];
  assert.equal(resultsVerdict(rs).status, "unverifiable");
  const rec = buildRecord(
    { feature: FID, revision: 4, reference: {} },
    { results: rs, snapshotDigest: "d" },
  );
  assert.deepEqual([rec.ok, rec.contractRevision, rec.referenceId], [false, 4, null]);
});
