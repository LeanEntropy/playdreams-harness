import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { postExport, preExport, presetVersion, verifiedExport } from "./build-verify.mjs";
import { run as accept } from "./feature-accept.mjs";
import { snapshot } from "./lib/build-snapshot.mjs";
import { readBuildRecords } from "./lib/build-verify-store.mjs";
import { FID, makeProject, ownerFeedback } from "./lib/feature-checks-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const gutCheck = {
  id: "lily.scale",
  kind: "gut",
  required: true,
  target: "tests/unit/test_streak.gd::test_the_lily_never_scales",
  clauses: ["R1.1"],
};

const git = (root, ...args) =>
  execFileSync(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.hooksPath=", ...args],
    { windowsHide: true, cwd: root, encoding: "utf8" },
  ).trim();

const STREAK = (root) => path.join(root, "Game/scripts/streak.gd");
const fixed = (root) =>
  writeFileSync(STREAK(root), "extends Node\n# FIXED: lily keeps its scale\n");

/** A git project with a gut check; the behavioural check passes iff streak.gd carries the fix. */
function repo({ checks = [gutCheck], config } = {}) {
  const root = makeProject({ checks });
  if (config)
    writeFileSync(
      path.join(root, ".playdreams/config.json"),
      JSON.stringify({ engine: "godot", gameDir: "Game", ...config }),
    );
  writeFileSync(path.join(root, ".gitignore"), ".playdreams/var/\n");
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  return root;
}

function deps(over = {}) {
  const calls = [];
  return {
    calls,
    runSmokeFn: async ({ projectDir }) => {
      calls.push(projectDir);
      return readFileSync(path.join(projectDir, "scripts/streak.gd"), "utf8").includes("FIXED")
        ? { ok: true, status: "ran", collected: 1 }
        : { ok: false, status: "ran", exitCode: 1, errorCount: 1, note: "lily scaled to 1.2" };
    },
    userDirFn: () => null,
    engine: "godot",
    dispatchRows: [],
    ...over,
  };
}

const pre = (root, d, o = {}) =>
  preExport({ root, projectDir: path.join(root, "Game"), deps: d, ...o });

function acceptFix(root, { commit, release = "1.4.0", now } = {}) {
  const src = ownerFeedback(root, "the lily fix is right");
  const r = accept(
    [
      "--feature",
      FID,
      "--release",
      release,
      "--clauses",
      "R1.1",
      "--source",
      String(src),
      ...(commit ? ["--commit", commit] : []),
      "--root",
      root,
    ],
    now ? { now } : {},
  );
  assert.equal(r.code, 0, r.err);
}

const artifactIn = (_root, body = "aab-bytes") => {
  const p = path.join(makeTempDir("pd-bv-out-"), "release.aab");
  writeFileSync(p, body);
  return p;
};

test("dirty tree: the recorded digest is the working tree's, not HEAD's", async () => {
  const root = repo();
  const head = snapshot(path.join(root, "Game")).snapshotDigest;
  fixed(root);
  const d = deps();
  const p = await pre(root, d);
  const { record } = postExport(p.state, { artifactPath: artifactIn(root) });
  assert.notEqual(record.snapshotDigest, head);
  assert.equal(record.snapshotDigest, snapshot(path.join(root, "Game")).snapshotDigest);
  assert.equal(record.dirty, true);
  assert.deepEqual(record.dirtyPaths, ["scripts/streak.gd"]);
  assert.equal(record.commit, git(root, "rev-parse", "HEAD"));
});

test("a file changed between the pre- and post-export calls fails the build", async () => {
  const root = repo();
  fixed(root);
  const p = await pre(root, deps(), { distribution: true });
  assert.equal(p.refused, false, p.lines.join("\n"));
  writeFileSync(path.join(root, "Game/scripts/late.gd"), "extends Node\n");
  const post = postExport(p.state, { artifactPath: artifactIn(root) });
  assert.equal(post.blocked, true);
  assert.equal(post.record.label, "REFUSED");
  assert.match(post.record.failures.join(), /changed during the export/);
});

test("the export's own outputs (.export/, screenshots/, .godot/) are not snapshot identity", async () => {
  const root = repo();
  fixed(root);
  const p = await pre(root, deps(), { distribution: true });
  const out = path.join(root, "Game/.export/android/release.aab");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, "aab");
  mkdirSync(path.join(root, "Game/.godot"), { recursive: true });
  writeFileSync(path.join(root, "Game/.godot/uid_cache.bin"), "x");
  const post = postExport(p.state, { artifactPath: out });
  assert.equal(post.blocked, false, post.lines.join("\n"));
  assert.equal(post.record.label, "distribution");
});

test("cache: an unchanged snapshot reuses the result, a change re-runs it", async () => {
  const root = repo();
  fixed(root);
  const d = deps();
  await pre(root, d);
  await pre(root, d);
  assert.equal(d.calls.length, 1, "second run hit the cache");
  writeFileSync(STREAK(root), "extends Node\n# FIXED again\n");
  const p = await pre(root, d);
  assert.equal(d.calls.length, 2, "a changed snapshot re-runs");
  assert.equal(p.state.body.checks[0].cached, false);
});

test("an acceptance recorded after the build started is ignored", async () => {
  const root = repo();
  const d = deps({ now: () => "2020-01-01T00:00:00.000Z" });
  fixed(root);
  acceptFix(root);
  const p = await pre(root, d, { release: "1.4.0" });
  assert.deepEqual(p.state.body.acceptances, []);
});

test("an acceptance with no linked check is unresolved: distribution refused, debug labelled", async () => {
  const root = repo({ checks: [] });
  acceptFix(root);
  const dist = await pre(root, deps(), { distribution: true, release: "1.4.0" });
  assert.equal(dist.refused, true);
  assert.equal(dist.record.acceptances[0].status, "unresolved");
  const dbg = await verifiedExport(
    { root, projectDir: path.join(root, "Game"), deps: deps(), release: "1.4.0" },
    async () => artifactIn(root),
  );
  assert.equal(dbg.blocked, false);
  assert.equal(dbg.record.label, "DIAGNOSTIC");
  assert.match(dbg.record.failures.join(), /acceptance seq \d+ .* unresolved: no linked check/);
});

test("DONE: a reverted accepted fix is refused for --release, labelled for debug, and named", async () => {
  const root = repo();
  fixed(root);
  git(root, "commit", "-qam", "fix the lily");
  const fix = git(root, "rev-parse", "HEAD");
  acceptFix(root, { commit: fix });
  git(root, "revert", "--no-edit", "HEAD");
  let exported = 0;
  const exportFn = async () => {
    exported++;
    return artifactIn(root);
  };
  const o = { root, projectDir: path.join(root, "Game"), release: "1.4.0" };
  const rel = await verifiedExport({ ...o, deps: deps(), distribution: true }, exportFn);
  assert.equal(rel.blocked, true);
  assert.equal(exported, 0, "Godot never ran for the refused --release build");
  assert.equal(rel.record.label, "REFUSED");
  assert.deepEqual(
    rel.record.ancestry.map((a) => a.ancestor),
    [true],
    "the revert keeps the fix in ancestry",
  );
  assert.equal(rel.record.checks[0].id, `${FID}/lily.scale`);
  assert.equal(rel.record.checks[0].verdict, "fail");
  assert.equal(rel.record.snapshotDigest, snapshot(path.join(root, "Game")).snapshotDigest);
  assert.match(rel.record.failures.join("\n"), /check F-BLOOM\/lily\.scale fail/);
  const dbg = await verifiedExport({ ...o, deps: deps() }, exportFn);
  assert.equal(dbg.blocked, false);
  assert.equal(exported, 1);
  assert.equal(dbg.record.label, "DIAGNOSTIC");
  assert.match(dbg.lines.join("\n"), /DIAGNOSTIC build — not verified/);
  assert.equal(readBuildRecords(root).length, 2);
});

test("a cherry-picked fix: ancestry fails, the check passes, the build is allowed", async () => {
  const root = repo();
  const main = git(root, "rev-parse", "--abbrev-ref", "HEAD");
  git(root, "checkout", "-qb", "side");
  fixed(root);
  git(root, "commit", "-qam", "fix on a side branch");
  const fix = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-q", main);
  // main moves on first, so the cherry-pick can never reproduce the side commit's sha
  writeFileSync(path.join(root, "docs/notes.md"), "main moved on\n");
  git(root, "add", "docs/notes.md");
  git(root, "commit", "-qm", "unrelated work on main");
  git(root, "cherry-pick", fix);
  acceptFix(root, { commit: fix });
  const r = await verifiedExport(
    {
      root,
      projectDir: path.join(root, "Game"),
      deps: deps(),
      distribution: true,
      release: "1.4.0",
    },
    async () => artifactIn(root),
  );
  assert.equal(r.blocked, false, r.lines.join("\n"));
  assert.equal(r.record.label, "distribution");
  assert.equal(r.record.ancestry[0].ancestor, false);
  assert.equal(r.record.acceptances[0].status, "pass");
});

test("no Godot on the box: checks unverifiable — distribution refused, debug labelled", async () => {
  const root = repo();
  fixed(root);
  const noGodot = { runSmokeFn: async () => ({ status: "no_godot", note: "GODOT_BIN not found" }) };
  const dist = await pre(root, deps(noGodot), { distribution: true });
  assert.equal(dist.refused, true);
  assert.equal(dist.record.checks[0].verdict, "unverifiable");
  const p = await pre(root, deps(noGodot));
  const dbg = postExport(p.state, { artifactPath: artifactIn(root) });
  assert.equal(dbg.record.label, "DIAGNOSTIC");
  assert.match(dbg.record.failures.join(), /GUT did not run \(no_godot/);
});

test("unresolved ownership is labelled by default and blocks only with unresolvedBlocks", async () => {
  const root = repo();
  fixed(root);
  const plain = await pre(root, deps(), { distribution: true });
  assert.equal(plain.refused, false);
  assert.ok(plain.state.body.unresolvedPaths.includes("Game/project.godot"));
  assert.match(plain.lines.join("\n"), /unresolved ownership \(labelled\)/);
  const strict = repo({ config: { featureContracts: { unresolvedBlocks: true } } });
  fixed(strict);
  const s = await pre(strict, deps(), { distribution: true });
  assert.equal(s.refused, true);
  assert.match(s.record.failures.join(), /unresolved file ownership/);
});

test("a project with no feature contracts is never blocked and says so", async () => {
  const root = makeTempDir("pd-bv-none-");
  mkdirSync(path.join(root, ".playdreams"), { recursive: true });
  mkdirSync(path.join(root, "Game"), { recursive: true });
  writeFileSync(path.join(root, ".playdreams/config.json"), '{"engine":"godot","gameDir":"Game"}');
  writeFileSync(path.join(root, "Game/project.godot"), "[application]\n");
  const r = await verifiedExport(
    { root, projectDir: path.join(root, "Game"), deps: deps(), distribution: true },
    async () => artifactIn(root),
  );
  assert.equal(r.record.label, "distribution");
  assert.equal(r.record.noContracts, true);
  assert.equal(r.record.dirty, null, "not a git repo: dirtiness unknown, still recorded");
  assert.match(r.lines.join("\n"), /no feature contracts/);
});

test("pins carried by dispatch rows since the last build report drift", async () => {
  const root = repo();
  fixed(root);
  const rows = [{ ts: "2999-01-01T00:00:00Z", featurePins: [{ feature: FID, revision: 1 }] }];
  const p = await pre(root, deps({ dispatchRows: rows }));
  assert.deepEqual(
    p.state.body.pinDrift.map((x) => [x.feature, x.pinned, x.current]),
    [[FID, 1, 2]],
  );
});

test("presetVersion reads version/name of the named preset only", () => {
  const cfg =
    '[preset.0]\nname="Android"\n[preset.0.options]\nversion/name="0.9"\n' +
    '[preset.1]\nname="Android Release"\n[preset.1.options]\nversion/name="1.4.0"\n';
  assert.equal(presetVersion(cfg, "Android Release"), "1.4.0");
  assert.equal(presetVersion(cfg, "Android"), "0.9");
  assert.equal(presetVersion(cfg, "iOS"), null);
});

test("exportGate (the exporters' hook): refuses a failing --release, labels and records a debug build", async () => {
  const { exportGate } = await import("./build-verify.mjs");
  const root = repo();
  const quiet = { log: () => {}, err: () => {} };
  const o = { repoRoot: root, project: path.join(root, "Game"), preset: "Android", ...quiet };
  const rel = await exportGate({ ...o, distribution: true, deps: deps() });
  assert.equal(rel.refused, true);
  const dbg = await exportGate({ ...o, distribution: false, deps: deps() });
  assert.equal(dbg.refused, false);
  const post = dbg.post(artifactIn(root));
  assert.equal(post.blocked, false);
  assert.equal(post.record.label, "DIAGNOSTIC");
  assert.deepEqual(
    readBuildRecords(root).map((r) => r.label),
    ["REFUSED", "DIAGNOSTIC"],
  );
});
