// The one detached refresh child: independent jobs (own due time, off-switch, timeout, failure
// record, 1 h retry), an exclusive lock so two startup sessions never double-refresh, and a
// banner-side launcher that spawns at most once and never when nothing is due.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  acquireLock,
  dueJobs,
  JOBS,
  LOCK_STALE_MS,
  maybeLaunch,
  RETRY_MS,
  readState,
  runScheduler,
  SCHEDULER_LOCK,
} from "./refresh-scheduler.mjs";
import { UPDATE_CHECK_CACHE } from "./update-check.mjs";

const NOW = Date.parse("2026-11-06T12:00:00Z");
const put = (root, rel, data) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const project = (cfg = { engine: "web" }) => {
  const root = makeTempDir("refresh-sched-");
  put(root, ".playdreams/config.json", cfg);
  return root;
};
const job = (id, run, extra = {}) => ({
  id,
  intervalMs: 86_400_000,
  enabled: () => true,
  run,
  ...extra,
});
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const noNetwork = async () => {
  throw new Error("offline");
};
// Real jobs, no real network or spawn: every dependency is injected.
const deps = {
  harnessUpdate: {
    source: { kind: "git", value: "https://example.com/not-github.git" },
    fetchFn: noNetwork,
    env: {},
    gitRunner: () => {
      throw new Error("no credential helper");
    },
  },
  toolLatest: { fetchFn: async () => okJson({ versions: {}, time: {} }) },
  cliVersions: { env: { PATH: "" }, run: () => "" },
};

test("cold caches: every enabled job is due; engine-version only in a Godot project", () => {
  assert.deepEqual(dueJobs(project(), { now: NOW }), [
    "harness-update",
    "cli-versions",
    "tool-latest",
  ]);
  assert.deepEqual(dueJobs(project({ engine: "godot" }), { now: NOW }), [
    "harness-update",
    "cli-versions",
    "tool-latest",
    "engine-version",
  ]);
  const policy = JOBS.find((j) => j.id === "policy");
  assert.equal(policy.enabled(project()), false, "no compat key configured: no policy fetch");
  const keyed = project();
  mkdirSync(join(keyed, ".playdreams"), { recursive: true });
  writeFileSync(
    join(keyed, ".playdreams/compat-keys.json"),
    JSON.stringify({ keys: [{ keyId: "t", alg: "ed25519", publicKey: "x" }] }),
  );
  assert.ok(dueJobs(keyed, { now: NOW }).includes("policy"), "a configured key makes it due");
});

test("off-switches: updateCheck.enabled=false skips harness-update; toolCurrency.enabled=false the tool jobs", () => {
  const a = project({ engine: "web", updateCheck: { enabled: false } });
  assert.deepEqual(dueJobs(a, { now: NOW }), ["cli-versions", "tool-latest"]);
  const b = project({ engine: "web", toolCurrency: { enabled: false } });
  assert.deepEqual(dueJobs(b, { now: NOW }), ["harness-update"]);
});

test("harness-update keeps its 12 h cadence from the update-check cache", () => {
  const root = project();
  put(root, UPDATE_CHECK_CACHE, {
    latest: "1.0.0",
    checkedAt: new Date(NOW - 60_000).toISOString(),
  });
  assert.ok(!dueJobs(root, { now: NOW }).includes("harness-update"));
  assert.ok(dueJobs(root, { now: NOW + 12 * 3600_000 }).includes("harness-update"));
});

test("no source / no credential: harness-update fails and is recorded; the tool jobs still run", async () => {
  const root = project();
  const r = await runScheduler(root, { now: NOW, deps });
  assert.deepEqual(r.failed, ["harness-update"]);
  assert.deepEqual(r.ran, ["cli-versions", "tool-latest"]);
  const s = readState(root);
  assert.match(s.jobs["harness-update"].lastError, /no latest version/);
  assert.ok(s.jobs["tool-latest"].lastOkAt);
  assert.deepEqual(dueJobs(root, { now: NOW + 60_000 }), [], "a failed job waits for the retry");
  assert.deepEqual(
    dueJobs(root, { now: NOW + RETRY_MS + 60_000 }),
    ["harness-update"],
    "1 h retry",
  );
});

test("a throwing or hanging job never skips the next one", async () => {
  const root = project();
  const ran = [];
  const jobs = [
    job("boom", () => {
      throw new Error("bad");
    }),
    job("hang", () => new Promise(() => {})),
    job("fine", () => ran.push("fine")),
  ];
  const r = await runScheduler(root, { now: NOW, jobs, timeoutMs: 50 });
  assert.deepEqual(r.failed, ["boom", "hang"]);
  assert.deepEqual(ran, ["fine"]);
  assert.match(readState(root).jobs.hang.lastError, /timed out/);
});

test("two startup sessions at once: one takes the lock, each job runs once", async () => {
  const root = project();
  let runs = 0;
  const slow = job("slow", async () => {
    runs++;
    await new Promise((r) => setTimeout(r, 100));
  });
  const [a, b] = await Promise.all([
    runScheduler(root, { now: NOW, jobs: [slow] }),
    runScheduler(root, { now: NOW, jobs: [slow] }),
  ]);
  assert.equal(runs, 1);
  assert.deepEqual([a.locked, b.locked].sort(), [false, true]);
  assert.ok(acquireLock(root, { now: NOW }), "the lock is released afterwards");
});

test("a stale lock (crashed child) is broken; a live one is respected", () => {
  const root = project();
  const p = put(root, SCHEDULER_LOCK, "{}");
  assert.equal(acquireLock(root), null);
  const old = new Date(Date.now() - LOCK_STALE_MS - 60_000);
  utimesSync(p, old, old);
  const lock = acquireLock(root);
  assert.ok(lock);
  assert.match(readFileSync(p, "utf8"), /"pid"/);
  lock.release();
});

test("maybeLaunch: launches once when due, not again within 1 h, never when nothing is due", () => {
  const root = project();
  const calls = [];
  const launch = (r) => calls.push(r);
  assert.equal(maybeLaunch(root, { now: NOW, launch }), true);
  assert.equal(maybeLaunch(root, { now: NOW + 60_000, launch }), false);
  assert.equal(calls.length, 1);
  const idle = project({
    engine: "web",
    updateCheck: { enabled: false },
    toolCurrency: { enabled: false },
  });
  assert.equal(maybeLaunch(idle, { now: NOW, launch }), false);
  assert.equal(calls.length, 1);
  const boom = () => {
    throw new Error("x");
  };
  assert.equal(maybeLaunch(project(), { now: NOW, launch: boom }), false, "never throws");
});
