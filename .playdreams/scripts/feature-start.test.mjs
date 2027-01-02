import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beginFeature } from "./feature-start.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { stampUiBaseline, UI_BASELINE } from "./ui-baseline.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function project({
  lane = "production",
  engine = "godot",
  feature = { id: null, status: null },
} = {}) {
  const root = makeTempDir("pd-fstart-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  w(".playdreams/config.json", JSON.stringify({ engine, gameDir: "." }));
  w("scenes/ui/menu.tscn", "[gd_scene]\n");
  w(SCOPE_STATE, JSON.stringify({ lane, stage: "implementation", engine: { engine }, feature }));
  w(
    "sprint-status.yaml",
    "development_status:\n  epic-1: backlog\n  1-1-grid: ready-for-dev\n  1-2-hud: ready-for-dev\n",
  );
  return root;
}
const ledger = (root) => JSON.parse(readFileSync(path.join(root, SCOPE_STATE), "utf8"));
const baseline = (root) =>
  existsSync(path.join(root, UI_BASELINE))
    ? JSON.parse(readFileSync(path.join(root, UI_BASELINE), "utf8"))
    : null;

test("production + godot: beginFeature sets the ledger feature AND stamps its UI baseline", () => {
  const root = project();
  const r = beginFeature(root, "1-1-grid");
  assert.equal(r.started, true);
  assert.equal(ledger(root).feature.id, "1-1-grid");
  assert.equal(baseline(root).featureId, "1-1-grid");
  assert.equal(baseline(root).count, 1);
  const again = beginFeature(root, "1-1-grid");
  assert.equal(again.started, false, "idempotent: an in-flight feature keeps its baseline");
});

test("prototype lane and the web engine: a no-op (ledger and baseline untouched)", () => {
  for (const opts of [{ lane: "prototype" }, { engine: "web" }]) {
    const root = project(opts);
    const r = beginFeature(root, "1-1-grid");
    assert.equal(r.started, false, JSON.stringify(opts));
    assert.equal(ledger(root).feature.id, null);
    assert.equal(baseline(root), null);
  }
});

test("another feature in flight is never displaced (parallel stories)", () => {
  const root = project({ feature: { id: "1-1-grid", status: "built" } });
  const r = beginFeature(root, "1-2-hud");
  assert.equal(r.started, false);
  assert.match(r.reason, /1-1-grid is in flight/);
  assert.equal(ledger(root).feature.id, "1-1-grid");
  assert.equal(baseline(root), null);
});

test("no ledger: nothing to start, nothing thrown", () => {
  const root = makeTempDir("pd-fstart-none-");
  assert.equal(beginFeature(root, "x").started, false);
});

test("the REAL start path: sprint-status.mjs `--status in-progress` stamps the baseline", () => {
  const root = project();
  const out = execFileSync(
    process.execPath,
    [
      path.join(HERE, "sprint-status.mjs"),
      "update",
      "--file",
      "sprint-status.yaml",
      "--story",
      "1-1-grid",
      "--status",
      "in-progress",
    ],
    { windowsHide: true, cwd: root, env: spawnEnvForTests(), encoding: "utf8" },
  );
  assert.match(out, /"started": true/);
  assert.equal(ledger(root).feature.id, "1-1-grid");
  assert.equal(baseline(root).featureId, "1-1-grid");
});

test("the documented orchestrator path: scope-state set-feature --start stamps it; prototype skips", () => {
  const run = (root) =>
    execFileSync(
      process.execPath,
      [path.join(HERE, "scope-state.mjs"), "set-feature", "--start", "F-1"],
      { windowsHide: true, cwd: root, env: spawnEnvForTests(), encoding: "utf8" },
    );
  const prod = project();
  run(prod);
  assert.equal(baseline(prod).featureId, "F-1");
  const proto = project({ lane: "prototype" });
  assert.match(run(proto), /skipped/);
  assert.equal(baseline(proto), null);
});

// ── terra wave6b #2 (restamp dodge) and #4 (race / partial failure) ──
const gitIn = (root, ...a) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-C", root, ...a], {
    windowsHide: true,
    stdio: "pipe",
  });

test("a baseline is IMMUTABLE: the same id cannot be re-stamped, even after done", () => {
  const root = project();
  assert.equal(beginFeature(root, "F-1").started, true);
  const s = ledger(root);
  writeFileSync(
    path.join(root, SCOPE_STATE),
    JSON.stringify({ ...s, feature: { ...s.feature, status: "done" } }),
  );
  writeFileSync(path.join(root, "scenes/ui/menu.tscn"), "[gd_scene changed]\n"); // UI work, then "restart"
  const r = beginFeature(root, "F-1");
  assert.equal(r.started, false);
  assert.match(r.reason, /baselines are immutable/);
  assert.doesNotMatch(r.reason, /rolled back/, "refused BEFORE the ledger is touched");
  assert.throws(() => stampUiBaseline(root, "F-1"), /immutable/, "the writer refuses too");
  assert.notEqual(baseline(root).uiDigest, undefined);
  assert.equal(
    beginFeature(root, "F-2").started,
    true,
    "a NEW id may start once nothing is in flight",
  );
  assert.deepEqual(
    baseline(root).history.map((h) => h.featureId),
    ["F-1"],
  );
  assert.equal(beginFeature(root, "F-1").started, false, "an id in history stays refused");
});

test("a dirty or all-untracked start is NOT refused — the baseline records startDirty + paths", () => {
  const fresh = project();
  gitIn(fresh, "init", "-q"); // a new repo: every Jen-class file is untracked
  assert.equal(beginFeature(fresh, "F-1").started, true);
  assert.equal(baseline(fresh).startDirty, true);
  assert.deepEqual(baseline(fresh).dirtyFiles, ["scenes/ui/menu.tscn"]);
  const root = project();
  gitIn(root, "init", "-q");
  gitIn(root, "add", "-A");
  gitIn(root, "commit", "-q", "-m", "base");
  assert.equal(beginFeature(root, "F-1").started, true);
  assert.equal(baseline(root).startDirty, false, "clean tree");
  const s = ledger(root);
  writeFileSync(
    path.join(root, SCOPE_STATE),
    JSON.stringify({ ...s, feature: { ...s.feature, status: "done" } }),
  );
  writeFileSync(path.join(root, "scenes/ui/menu.tscn"), "[gd_scene edited]\n");
  assert.equal(beginFeature(root, "F-2").started, true, "edited-but-uncommitted UI starts too");
  assert.equal(baseline(root).startDirty, true);
  assert.deepEqual(baseline(root).dirtyFiles, ["scenes/ui/menu.tscn"]);
  const nogit = project();
  assert.equal(beginFeature(nogit, "F-1").started, true);
  assert.equal(baseline(nogit).uncommitted.status, "unverifiable");
  assert.equal(baseline(nogit).startDirty, null, "undecidable without git");
});

test("rollback patches ONLY the start's fields: a concurrent unrelated ledger write survives", () => {
  const root = project();
  const statePath = path.join(root, SCOPE_STATE);
  const r = beginFeature(root, "F-1", {
    stamp: () => {
      const cur = JSON.parse(readFileSync(statePath, "utf8")); // another writer, mid-transaction
      writeFileSync(statePath, JSON.stringify({ ...cur, gates: { A_artDirection: "approved" } }));
      throw new Error("disk full");
    },
  });
  assert.equal(r.started, false);
  const after = ledger(root);
  assert.deepEqual(after.gates, { A_artDirection: "approved" }, "the concurrent write survived");
  assert.deepEqual(after.feature, { id: null, status: null }, "the start's feature was undone");
  assert.equal(after.artGate, undefined, "a newly set artGate.since was undone");
});

test("partial failure: a baseline stamp that throws rolls the ledger back", () => {
  const root = project();
  const before = readFileSync(path.join(root, SCOPE_STATE), "utf8");
  const r = beginFeature(root, "F-1", {
    stamp: () => {
      throw new Error("disk full");
    },
  });
  assert.equal(r.started, false);
  assert.match(r.reason, /rolled back/);
  assert.deepEqual(ledger(root), JSON.parse(before));
  assert.equal(baseline(root), null);
});

test("the first stamp records artGate.since; the feature carries baselineAt", () => {
  const root = project();
  beginFeature(root, "F-1");
  const s = ledger(root);
  assert.equal(typeof s.artGate.since, "string");
  assert.equal(s.feature.baselineAt, s.artGate.since);
});

test("RACE: two workers starting different features at once — exactly one wins, ledger and baseline agree", async () => {
  const root = project();
  const url = pathToFileURL(path.join(HERE, "feature-start.mjs")).href;
  const child = (id) =>
    new Promise((resolve, reject) =>
      execFile(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { beginFeature } from ${JSON.stringify(url)}; console.log(JSON.stringify(beginFeature(${JSON.stringify(root)}, ${JSON.stringify(id)})));`,
        ],
        { windowsHide: true, env: spawnEnvForTests() },
        (err, out) => (err ? reject(err) : resolve(JSON.parse(out))),
      ),
    );
  const results = await Promise.all([child("A-1"), child("B-1"), child("C-1")]);
  assert.equal(results.filter((r) => r.started).length, 1, JSON.stringify(results));
  const winner = results.find((r) => r.started).featureId;
  assert.equal(ledger(root).feature.id, winner);
  assert.equal(baseline(root).featureId, winner);
});
