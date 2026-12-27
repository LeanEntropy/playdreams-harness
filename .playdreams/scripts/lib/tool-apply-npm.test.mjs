// The npm-mcp / local npm-cli update against REAL temporary package trees: fixture packages packed
// with `npm pack`, installed by real npm from `file:` tarballs, the registry unreachable (never the
// network). Covers: success (pending-restart, then kept on a launcher start), only the planned
// version installed, the running tree never modified, integrity mismatch, expired plan, absent
// lockfile, failed download, a probe failure, a CLI surface, tree pruning and the dev-repo guard.
// Crash recovery and rollback: tool-apply-npm-recover.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import nodeFs, { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { main } from "../tool-currency.mjs";
import { resolveExternal } from "./local-pkg.mjs";
import { readJson, recordLaunch } from "./mcp-external.mjs";
import { tarballIntegrity } from "./npm-fixtures.mjs";
import { fixturePlan, npmWorld } from "./tool-apply-fixtures.mjs";
import { settleAll } from "./tool-currency-cli.mjs";
import { createTxn, listTxns } from "./tool-txn.mjs";

const EXT = ".playdreams/mcp-external";
let W;
let C7;
const ver = (...a) => W.ver(...a);
const specFor = (p) => W.specFor(p);
const run = (...a) => W.run(...a);
const plan = (...a) => W.plan(...a);
const project = (o) => W.project(o);
const hashTree = (dir) => {
  const h = createHash("sha256");
  for (const f of [
    "package.json",
    "package-lock.json",
    `node_modules/${C7}/package.json`,
    `node_modules/${C7}/cli.js`,
  ])
    if (existsSync(join(dir, f))) h.update(f).update(readFileSync(join(dir, f)));
  return h.digest("hex");
};

before(() => {
  W = npmWorld("tool-apply-npm-");
  C7 = W.C7;
});

test("success: only the planned version, staged tree, running tree untouched, pending-restart → kept", async () => {
  const root = project();
  const before = hashTree(join(root, EXT));
  const p = plan(root, "4.5.0");
  W.npm.calls.length = 0;
  const r = await run(root, p.id);
  assert.equal(r.code, 0, r.text);
  assert.equal(r.j.outcome, "pending-restart");
  assert.match(r.text, /Restart Claude Code/);
  const installs = W.npm.calls.filter((c) => ["install", "rebuild"].includes(c.args[0]));
  assert.deepEqual(
    installs.map((c) => c.args),
    [
      ["install", specFor(p), "--save-exact", "--no-audit", "--no-fund", "--ignore-scripts"],
      ["rebuild", "--no-audit", "--no-fund"],
    ],
  );
  assert.equal(hashTree(join(root, EXT)), before, "the running server's tree is never modified");
  assert.equal(readJson(nodeFs, join(root, EXT, "active.json")).tree, `trees/${r.j.id}`);
  assert.equal(ver(root), "4.5.0");
  assert.deepEqual(r.j.checks, ["probe:init", "probe:tools", "probe:schemas"]);
  // A start recorded from the OLD tree, or before activation, does not settle it.
  recordLaunch(root, {
    pkg: C7,
    version: "3.2.3",
    from: "mcp-external",
    tree: join(root, EXT, "node_modules", C7),
  });
  settleAll(root);
  assert.equal(listTxns(root).at(-1).outcome, "pending-restart");
  const hit = resolveExternal(C7, null, { root });
  recordLaunch(
    root,
    { pkg: C7, version: "4.5.0", from: "mcp-external", tree: hit.dir },
    { now: Date.now() + 1000 },
  );
  assert.equal(main(["status"], { root, print: () => {} }), 0);
  assert.equal(listTxns(root).at(-1).outcome, "kept");
  // One tool-update event per outcome; the payload carries no paths.
  const events = readFileSync(join(root, ".playdreams/var/tracking/telemetry.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((e) => e.kind === "tool-update");
  assert.deepEqual(
    events.map((e) => e.outcome),
    ["pending-restart", "kept"],
  );
  for (const e of events) {
    // harnessVersion is envelope, like eventId (b84d5852 stamps it on every row).
    const { ts, kind, ctx, eventId, harnessVersion, ...payload } = e;
    assert.equal(typeof harnessVersion, "string");
    assert.deepEqual(Object.keys(payload).sort(), [
      "failedCheck",
      "from",
      "os",
      "outcome",
      "to",
      "tool",
    ]);
    assert.ok(!Object.values(payload).some((v) => /[\\/]/.test(String(v ?? ""))), "no paths");
  }
});

test("integrity mismatch fails; nothing active changes; the staged tree is removed", async () => {
  const root = project();
  const p = plan(root, "4.5.0", { integrity: tarballIntegrity(W.tgz[`${C7}@4.6.0`]) });
  const r = await run(root, p.id);
  assert.equal(r.code, 1);
  assert.equal(r.j.outcome, "failed");
  assert.equal(r.j.failedCheck, "integrity");
  assert.equal(ver(root), "3.2.3");
  assert.ok(!existsSync(join(root, EXT, "trees", r.j.id)));
});

test("an expired plan, a missing plan and a malformed id are refused before anything runs", async () => {
  const root = project();
  const p = plan(root, "4.5.0");
  const late = await run(root, p.id, { now: Date.now() + 25 * 3_600_000 });
  assert.equal(late.code, 1);
  assert.match(late.text, /expired/);
  assert.match((await run(root, "nope-1")).text, /no plan nope-1/);
  assert.match((await run(root, "../x")).text, /not a plan id/);
  assert.equal(listTxns(root).length, 0);
});

test("absent lockfile: the staged install still pins and checks", async () => {
  const root = project({ lock: false });
  const r = await run(root, plan(root, "4.5.0").id);
  assert.equal(r.j.outcome, "pending-restart", r.text);
});

test("failed download (registry unreachable) → failed, nothing active changed", async () => {
  const root = project();
  const r = await run(root, plan(root, "4.5.0").id, { specFor: (p) => `${p.pkg}@${p.version}` });
  assert.equal(r.j.outcome, "failed");
  assert.equal(r.j.failedCheck, "install");
  assert.equal(ver(root), "3.2.3");
});

test("probe failure (a tool removed upstream) → failed with probe:tools", async () => {
  const root = project();
  const r = await run(root, plan(root, "4.6.0").id);
  assert.equal(r.j.outcome, "failed");
  assert.equal(r.j.failedCheck, "probe:tools");
  assert.equal(ver(root), "3.2.3");
});

test("local npm-cli: CLI surface checked, kept at once; a dropped command fails; last two trees kept", async () => {
  const root = project();
  const cli = (version) =>
    fixturePlan(root, {
      tool: "unity-mcp-cli",
      class: "npm-cli",
      name: "unity-mcp-cli",
      pkg: "unity-mcp-cli",
      bin: "unity-mcp-cli",
      from: "0.72.1",
      version,
      integrity: tarballIntegrity(W.tgz[`unity-mcp-cli@${version}`]),
    });
  const bad = await run(root, cli("1.8.0").id);
  assert.equal(bad.j.failedCheck, "cli:surface");
  assert.match(bad.j.reason, /wait-for-ready/);
  const ok = await run(root, cli("1.7.0").id);
  assert.equal(ok.j.outcome, "kept", ok.text);
  assert.equal(ver(root, "unity-mcp-cli"), "1.7.0");
  const second = await run(root, plan(root, "4.5.0").id);
  assert.equal(second.j.outcome, "pending-restart");
  const third = await run(root, plan(root, "4.5.0").id);
  assert.equal(third.j.outcome, "pending-restart");
  assert.deepEqual(readdirSync(join(root, EXT, "trees")).sort(), [second.j.id, third.j.id].sort());
});

test("two updates of one tool in the same second get different ids (one id would wipe the active tree)", () => {
  const root = project();
  const now = Date.now();
  const p = { id: "p", tool: "context7", class: "npm-mcp", version: "4.5.0" };
  const ids = [1, 2, 3].map(() => createTxn(root, p, { now }).id);
  assert.equal(new Set(ids).size, 3, ids.join(", "));
  assert.equal(listTxns(root).length, 3);
});

test("the dev repo guard: apply refuses where mcp-external is the shipped seed", async () => {
  const root = project();
  writeFileSync(join(root, "marker"), "");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(root, "harness-dev"), { recursive: true });
  writeFileSync(join(root, "harness-dev", "_harness-dev.md"), "dev");
  const p = plan(root, "4.5.0");
  const r = await run(root, p.id);
  assert.equal(r.code, 1);
  assert.match(r.text, /harness dev repo.*SHIPPED SEED.*--allow-dev-repo/s);
  assert.equal(listTxns(root).length, 0);
  const forced = await run(root, p.id, { args: ["--allow-dev-repo"] });
  assert.equal(forced.j.outcome, "pending-restart");
});

test("a tampered tarball: integrity refused BEFORE any lifecycle script runs; a verified one runs them after", async () => {
  const root = project();
  rmSync(W.marker, { force: true });
  // The registry now serves 4.7.0 bytes the plan did not pin (its integrity is another tarball's).
  const p = plan(root, "4.7.0", { integrity: tarballIntegrity(W.tgz[`${C7}@4.5.0`]) });
  const r = await run(root, p.id);
  assert.equal(r.j.outcome, "failed");
  assert.equal(r.j.failedCheck, "integrity");
  assert.ok(!existsSync(W.marker), "no package code ran before the integrity check");
  assert.ok(!existsSync(join(root, EXT, "trees", r.j.id)), "nothing installed");
  assert.equal(ver(root), "3.2.3");
  const ok = await run(root, plan(root, "4.7.0").id);
  assert.equal(ok.j.outcome, "pending-restart", ok.text);
  assert.ok(existsSync(W.marker), "lifecycle scripts run once the integrity is verified");
});
