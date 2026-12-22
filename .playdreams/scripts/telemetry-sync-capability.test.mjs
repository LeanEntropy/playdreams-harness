import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  cli,
  docFor,
  HOUR,
  project as makeProject,
  NOW,
  tmpParent,
} from "./capability-fixture.mjs";
import { CAPABILITY_OUTBOX } from "./lib/capability-outbox.mjs";
import { syncCapability } from "./lib/capability-pass.mjs";
import { STATE_PATH } from "./lib/capability-state.mjs";
import { collectEntries } from "./lib/telemetry-streams.mjs";
import { readLastSync, recordSync } from "./lib/telemetry-upload.mjs";

const MIN = 60_000;
const DUE = NOW + 3 * HOUR;
const parents = [];
after(() => {
  for (const p of parents) nodeFs.rmSync(p, { recursive: true, force: true });
});
function filled(opts) {
  const parent = tmpParent("sync");
  parents.push(parent);
  const root = makeProject(parent, opts);
  if (!opts?.harness) assert.equal(cli(root, ["fill", "--stdin"], { doc: docFor(root) }).code, 0);
  return root;
}

/** A fake collector and one simulated sync run, mirroring telemetry-sync's main flow. */
function harness(root) {
  const requests = [];
  const scans = [];
  const post = async (payload) => {
    requests.push({ kind: "capability", payload: structuredClone(payload) });
  };
  const run = async (now, o = {}) => {
    const step = await syncCapability(root, {
      post,
      now,
      version: "1.200.0",
      env: {},
      lastSync: readLastSync(root),
      ctxOpts: { home: root, env: {} },
      scan: async () => scans.push(now),
      ...o,
    });
    if (step.identified === "upload") {
      requests.push({ kind: "identified", at: now });
      recordSync(root, { ok: true, count: 1 }, { now: () => new Date(now).toISOString() });
    }
    return step;
  };
  return { requests, scans, run };
}

test("a run that sends a capability request sends no identified chunk; uploads resume 30 min on", async () => {
  const root = filled();
  const h = harness(root);
  assert.equal((await h.run(DUE)).identified, "skip");
  assert.deepEqual(
    h.requests.map((r) => r.kind),
    ["capability"],
  );
  assert.equal((await h.run(DUE + 10 * MIN)).identified, "hold");
  assert.equal(h.requests.length, 1, "nothing identified within 30 min of the capability send");
  assert.equal((await h.run(DUE + 31 * MIN)).identified, "upload");
  assert.deepEqual(
    h.requests.map((r) => r.kind),
    ["capability", "identified"],
  );
  const body = h.requests[0].payload;
  // Anonymous: no project name at all (payloadOf never sends one) and an empty project id.
  assert.equal("project" in body, false);
  assert.equal(body.projectId, "");
  assert.equal(h.scans.length, 3, "the scan runs (when due) on every run");
});

test("an identified upload never carries a capability row", () => {
  const root = filled();
  assert.ok(nodeFs.existsSync(join(root, CAPABILITY_OUTBOX)));
  const { entries } = collectEntries(root, { queueRoot: root, projectId: "p-1" });
  for (const e of entries) assert.notEqual(e.rec?.category, "capability", e.stream);
  const queued = nodeFs.readFileSync(join(root, CAPABILITY_OUTBOX), "utf8");
  for (const e of entries) assert.ok(!queued.includes(JSON.stringify(e.rec)), e.stream);
});

test("switch off or the harness source repo: nothing scans or sends", async () => {
  const root = filled();
  const h = harness(root);
  const off = await h.run(DUE, { env: { HARNESS_TELEMETRY: "off" } });
  assert.equal(off.identified, "upload");
  assert.equal(h.scans.length, 0);
  assert.equal(h.requests.filter((r) => r.kind === "capability").length, 0);
  const dev = filled({ harness: true });
  const hd = harness(dev);
  assert.equal((await hd.run(DUE)).identified, "upload");
  assert.equal(hd.scans.length, 0);
  assert.equal(hd.requests.filter((r) => r.kind === "capability").length, 0);
  assert.equal(nodeFs.existsSync(join(dev, CAPABILITY_OUTBOX)), false);
});

test("a throwing scan or pass never fails the sync and never pairs two requests", async () => {
  const root = filled();
  const h = harness(root);
  const scan = async () => {
    throw new Error("scan exploded");
  };
  const logs = [];
  const r = await h.run(DUE, { scan, log: (m) => logs.push(m) });
  assert.equal(r.identified, "skip", "the pass still ran and sent");
  assert.ok(logs.some((m) => /scan exploded/.test(m)));
  const root2 = filled();
  const h2 = harness(root2);
  // the send record cannot be written after the request left: the pass throws
  const broken = {
    ...nodeFs,
    renameSync: (a, b) => {
      if (String(b).endsWith("capability-state.json")) throw new Error("disk full");
      return nodeFs.renameSync(a, b);
    },
  };
  const r2 = await h2.run(DUE, { fsLike: broken });
  assert.equal(r2.identified, "skip");
  assert.deepEqual(
    h2.requests.map((x) => x.kind),
    ["capability"],
  );
});

test("--dry-run prints the next capability request and writes nothing", async () => {
  const root = filled();
  const before = nodeFs.readFileSync(join(root, STATE_PATH), "utf8");
  const h = harness(root);
  const logs = [];
  const r = await h.run(DUE, { dry: true, log: (m) => logs.push(m) });
  assert.equal(r.identified, "upload");
  assert.equal(h.scans.length, 0, "no scan in a dry run");
  assert.equal(h.requests.filter((x) => x.kind === "capability").length, 0);
  assert.match(logs.join("\n"), /next request/);
  assert.match(logs.join("\n"), /"projectId": ""/);
  assert.doesNotMatch(logs.join("\n"), /"project":/);
  assert.equal(nodeFs.readFileSync(join(root, STATE_PATH), "utf8"), before);
});
