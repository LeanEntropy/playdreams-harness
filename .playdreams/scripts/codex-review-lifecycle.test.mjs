// The review lifecycle end to end (codex integration plan §2.7 + §2.9, Phase 3 acceptance), through
// the REAL startRun -> launch -> harvest / cancelRun, with the node stub of codex-review-stub.mjs.
// No codex binary and no model call.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { C, finished, git, H, lockFile, repo, run, until } from "./codex-review-stub.mjs";
import { isAlive } from "./lib/codex-proc.mjs";
import { sha256, verifySnapshot } from "./lib/codex-snapshot.mjs";

test("a complete run: the reviewed bytes match the manifest, the run passes, the lock is released", async () => {
  const { root } = repo();
  const lock = lockFile();
  const { r, dir } = run("complete", { root, lock });
  assert.equal(r.status, "launched", r.reason);
  assert.equal(r.review, "snapshot");
  assert.ok(r.argv.includes("--skip-git-repo-check"));
  assert.ok(r.argv.includes(r.snapshotDir), "-C points at the snapshot");
  const h = await finished(dir);
  assert.deepEqual(h.errors, []);
  assert.equal(h.v.status, "pass");
  assert.equal(h.lock, "released");
  assert.equal(existsSync(lock), false);
  const manifest = JSON.parse(
    readFileSync(join(r.snapshotDir, "_codex-review", "manifest.json"), "utf8"),
  );
  assert.equal(
    sha256(readFileSync(join(r.snapshotDir, "docs/plan.md"))),
    manifest.files["docs/plan.md"].sha256,
  );
  assert.deepEqual(verifySnapshot(r.snapshotDir, manifest, r.manifestHash), []);
  assert.ok(
    existsSync(join(r.snapshotDir, "_codex-review", "probe.txt")),
    "the probe lives in the snapshot",
  );
});

test("the lock is held until the process exits, not at turn.completed; a second launch is refused", async () => {
  const { root } = repo();
  const lock = lockFile();
  const { r, dir } = run("linger", { root, lock });
  assert.equal(r.status, "launched", r.reason);
  assert.equal(JSON.parse(readFileSync(lock, "utf8")).state, "running");
  const done = await until(() => {
    const h = H(dir);
    return h.turnCompleted ? h : null;
  });
  assert.equal(done.status, "running", "turn.completed alone does not finish the run");
  assert.equal(done.lock, "held");
  const second = run("complete", { root, lock });
  assert.equal(second.r.status, "busy");
  assert.match(second.r.reason, /already running on this machine/);
  assert.ok(!second.r.reason.includes(r.runId), "the machine-wide lock names no project run");
  writeFileSync(join(dir, "release"), "");
  const h = await finished(dir);
  assert.equal(h.v.status, "pass");
  assert.equal(h.lock, "released");
  assert.equal(existsSync(lock), false);
});

test("a failed launch releases the lock before returning", () => {
  const { root } = repo();
  const lock = lockFile();
  const { r } = run("complete", {
    root,
    lock,
    deps: {
      launch: () => {
        throw new Error("Start-Process failed");
      },
    },
  });
  assert.equal(r.status, "fail");
  assert.match(r.reason, /Start-Process failed/);
  assert.equal(existsSync(lock), false);
});

test("a hung run is killed at the deadline, its whole process tree with it, then the lock released", async () => {
  const { root } = repo();
  const lock = lockFile();
  const { r, dir } = run("hang", { root, lock, o: { "deadline-ms": 1 } });
  assert.equal(r.status, "launched", r.reason);
  assert.ok(r.processStartTime, "the start time was recorded");
  const gpid = Number(
    await until(
      () =>
        existsSync(join(dir, "grandchild.pid")) &&
        readFileSync(join(dir, "grandchild.pid"), "utf8"),
    ),
  );
  const h = H(dir);
  assert.equal(h.status, "finished");
  assert.equal(h.outcome, "timed-out");
  assert.equal(h.v.status, "fail");
  assert.match(h.errors.join("\n"), /passed its deadline/);
  assert.equal(h.lock, "released");
  await until(() => !isAlive(r.pid) && !isAlive(gpid), 10_000);
});

test("--cancel kills the process tree on demand and releases the lock", async () => {
  const { root } = repo();
  const lock = lockFile();
  const { r, dir } = run("hang", { root, lock });
  const gpid = Number(
    await until(
      () =>
        existsSync(join(dir, "grandchild.pid")) &&
        readFileSync(join(dir, "grandchild.pid"), "utf8"),
    ),
  );
  assert.equal(H(dir).status, "running");
  const h = C(dir);
  assert.equal(h.outcome, "cancelled");
  assert.equal(h.status, "finished");
  assert.equal(h.lock, "released");
  await until(() => !isAlive(r.pid) && !isAlive(gpid), 10_000);
});

test("--base: moving both refs mid-run does not change the reviewed patch", async () => {
  const f = repo();
  git(f.root, "checkout", "-q", "-b", "feature");
  f.put("docs/plan.md", "# the plan, revised\n");
  f.commit("change");
  const { r, dir } = run("linger", {
    root: f.root,
    lock: lockFile(),
    o: { mode: "code", targets: [], base: "main" },
  });
  assert.equal(r.status, "launched", r.reason);
  const patch = readFileSync(join(r.snapshotDir, "_codex-review", "patch.diff"), "utf8");
  f.put("docs/plan.md", "# moved on\n");
  f.commit("later");
  git(f.root, "branch", "-f", "main", "HEAD");
  writeFileSync(join(dir, "release"), "");
  const h = await finished(dir);
  assert.deepEqual(h.errors, []);
  assert.equal(readFileSync(join(r.snapshotDir, "_codex-review", "patch.diff"), "utf8"), patch);
  assert.notEqual(r.refs.base.sha, git(f.root, "rev-parse", "main").trim(), "the ref did move");
});

test("--live: an input edited mid-run is marked stale in the result", async () => {
  const f = repo();
  const { r, dir } = run("linger", { root: f.root, lock: lockFile(), o: { live: true } });
  assert.equal(r.status, "launched", r.reason);
  assert.equal(r.review, "live");
  assert.ok(!r.argv.includes("--skip-git-repo-check"));
  await until(() => H(dir).turnCompleted);
  f.put("docs/plan.md", "# edited during the review\n");
  writeFileSync(join(dir, "release"), "");
  const h = await finished(dir);
  assert.deepEqual(h.stale, ["docs/plan.md"]);
  assert.match(h.warnings.join("\n"), /STALE: 1 live input/);
  assert.equal(h.validity.status, "invalid", "in --live the tree IS the reviewed input");
  assert.match(h.errors.join("\n"), /working tree changed during the review/);
  assert.equal(h.treeChanged, null);
});

// Another agent's work during a snapshot review: a staged file edited again, a dirty file
// committed, a new untracked file. The manifest guards the reviewed bytes, so it only warns.
async function snapshotRunWithTreeChange(midRun = () => {}) {
  const f = repo();
  f.put("docs/a.md", "a\n");
  git(f.root, "add", "docs/a.md");
  f.put("docs/plan.md", "# dirty before the review\n");
  const { r, dir } = run("linger", { root: f.root, lock: lockFile() });
  assert.equal(r.status, "launched", r.reason);
  await until(() => H(dir).turnCompleted);
  f.put("docs/a.md", "a, edited\n");
  git(f.root, "commit", "-q", "-m", "other agent", "--", "docs/plan.md");
  f.put("new.md", "new\n");
  midRun(r);
  writeFileSync(join(dir, "release"), "");
  return finished(dir);
}

test("snapshot review: a working-tree change warns with every file and the run stays valid", async () => {
  const h = await snapshotRunWithTreeChange();
  assert.deepEqual(h.errors, []);
  assert.equal(h.validity.status, "valid");
  assert.equal(h.v.status, "pass");
  assert.deepEqual(h.treeChanged, {
    added: ["new.md"],
    removed: ["docs/plan.md"],
    modified: ["docs/a.md"],
  });
  assert.match(
    h.warnings.join("\n"),
    /TREE CHANGED .*check whether Codex wrote any.* added: new\.md\. removed: docs\/plan\.md\. modified: docs\/a\.md\./,
  );
});

test("snapshot review: changed snapshot bytes stay invalid even beside a tree change", async () => {
  const h = await snapshotRunWithTreeChange((r) =>
    writeFileSync(join(r.snapshotDir, "docs/plan.md"), "# tampered\n"),
  );
  assert.equal(h.validity.status, "invalid");
  assert.match(h.errors.join("\n"), /the snapshot changed during the review/);
  assert.ok(h.treeChanged, "the tree warning is still reported");
});

test("a schema-mode run: mode fixed at launch, --output-schema passed, valid + the reviewer's fail", async () => {
  const { root } = repo();
  const lock = lockFile();
  const findings = [
    {
      severity: "P1",
      confidence: "high",
      file: "docs/plan.md",
      line: 1,
      section: null,
      title: "step 2 needs step 3's output",
      requirement: "sequencing",
      scenario: "step 2 runs first and fails",
      fix: "swap them",
    },
  ];
  const { r, dir } = run("complete", {
    root,
    lock,
    o: { "output-mode": "schema" },
    behaviour: { verdict: "fail", findings },
  });
  assert.equal(r.status, "launched", r.reason);
  assert.equal(r.outputMode, "schema");
  assert.ok(r.argv.includes("--output-schema"));
  assert.equal(JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")).outputMode, "schema");
  const h = await finished(dir);
  assert.deepEqual(h.errors, []);
  assert.equal(h.validity.status, "valid");
  assert.equal(h.reviewVerdict, "fail");
  assert.equal(h.v.status, "pass", "a reviewer finding a defect is a working run");
});

test("a schema-mode run that echoes the wrong manifest hash is invalid; legacy is opt-in", async () => {
  const { root } = repo();
  const lock = lockFile();
  const bad = run("complete", {
    root,
    lock,
    o: { "output-mode": "schema" },
    behaviour: { proof: { manifestHash: "0".repeat(64) } },
  });
  const h = await finished(bad.dir);
  assert.equal(h.validity.status, "invalid");
  assert.match(h.errors.join("\n"), /manifestHash mismatch/);
  assert.equal(h.fallback, null, "a proof mismatch is not an output-format failure");
  const legacy = run("complete", { root, lock, o: { "output-mode": "legacy" } });
  assert.equal(legacy.r.outputMode, "legacy");
  assert.ok(!legacy.r.argv.includes("--output-schema"));
  assert.match(legacy.r.resolveWarnings.join("\n"), /no --context and no --live/);
  const l = await finished(legacy.dir);
  assert.equal(l.validity.status, "valid");
});

test("schema is the default; non-JSON output is invalid and prints the legacy rerun, not a rerun", async () => {
  const { root } = repo();
  const lock = lockFile();
  const behaviour = { raw: "Looks fine.\nVERDICT: pass" };
  const { r, dir } = run("complete", { root, lock, behaviour });
  assert.equal(r.outputMode, "schema");
  assert.ok(r.argv.includes("--output-schema"));
  const h = await finished(dir);
  assert.equal(h.validity.status, "invalid");
  assert.match(h.errors.join("\n"), /not valid JSON/);
  assert.match(h.fallback.reason, /Not rerun automatically/);
  assert.equal(
    h.fallback.command,
    "node .playdreams/scripts/codex-review.mjs plan --target docs/plan.md --allow-bypass --output-mode legacy --wait",
  );
});
