import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { test } from "node:test";
import { recordSync } from "../scripts/lib/telemetry-upload.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { FLUSH_EVERY_MS, flushIfDue, flushTelemetry } from "./telemetry-flush.mjs";

function recorder() {
  const calls = [];
  const spawnFn = (bin, args, opts) => {
    calls.push({ bin, args, opts });
    return { unref() {} };
  };
  return { calls, spawnFn };
}

test("the sync script is spawned by ABSOLUTE path, resolved from the install root", () => {
  // It used to spawn the bare relative ".playdreams/scripts/telemetry-sync.mjs". A SessionStart
  // hook's cwd is not guaranteed to be the repo root, and the spawn is detached with
  // stdio:"ignore" — so a wrong cwd meant the sync silently never ran and nothing reported it.
  const { calls, spawnFn } = recorder();
  flushTelemetry(spawnFn, {});
  assert.equal(calls.length, 1);
  const [script] = calls[0].args;
  assert.ok(isAbsolute(script), `expected an absolute script path, got "${script}"`);
  assert.ok(script.replaceAll("\\", "/").endsWith(".playdreams/scripts/telemetry-sync.mjs"));
  assert.ok(existsSync(script), "the resolved path must actually be the shipped script");
  assert.equal(calls[0].opts.cwd, HARNESS_ROOT);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.stdio, "ignore");
});

// Usage telemetry off no longer means nothing uploads: the lessons and insights switches are their
// own. These cases switch both of those off too, so "nothing may upload" holds.
const SHARE_OFF = { PLAYDREAMS_SHARE_LESSONS: "off", PLAYDREAMS_REPORT_INSIGHTS: "off" };

test("an OS-env switch-off skips the spawn once the 'reporting off' status is acknowledged", () => {
  const acked = makeTempDir("flush-acked-");
  recordSync(acked, { ok: true, reporting: "off", reportingAckTs: "t" });
  for (const key of [
    "HARNESS_TELEMETRY",
    "HARNESS_TELEMETRY_AUTOSEND",
    "HARNESS_TELEMETRY_COLLECTION",
  ])
    for (const v of ["0", "false", "no", "off", "OFF"]) {
      const { calls, spawnFn } = recorder();
      flushTelemetry(spawnFn, { [key]: v, ...SHARE_OFF }, { root: acked });
      assert.equal(calls.length, 0, `${key}="${v}" must not spawn`);
    }
  // not yet acknowledged: the sync runs once, to send the status ping
  const { calls, spawnFn } = recorder();
  flushTelemetry(
    spawnFn,
    { HARNESS_TELEMETRY: "off", ...SHARE_OFF },
    { root: makeTempDir("flush-unacked-") },
  );
  assert.equal(calls.length, 1);
});

test("all three switches off never spawns the sync, acknowledged or not", () => {
  const { calls, spawnFn } = recorder();
  const env = { HARNESS_TELEMETRY: "none", ...SHARE_OFF };
  flushTelemetry(spawnFn, env, { root: makeTempDir("flush-none-") });
  const root = makeTempDir("flush-none-stop-");
  assert.deepEqual(flushIfDue({ root, spawnFn, env }), { skipped: "off" });
  assert.equal(calls.length, 0);
});

test("usage telemetry off (acknowledged) or none still spawns while insights are on", () => {
  const acked = makeTempDir("flush-acked-share-");
  recordSync(acked, { ok: true, reporting: "off", reportingAckTs: "t" });
  for (const env of [
    { HARNESS_TELEMETRY: "none", PLAYDREAMS_REPORT_INSIGHTS: "on" },
    { HARNESS_TELEMETRY: "none", PLAYDREAMS_SHARE_LESSONS: "on", PLAYDREAMS_REPORT_INSIGHTS: "on" },
  ]) {
    const { calls, spawnFn } = recorder();
    flushTelemetry(spawnFn, env, { root: acked });
    assert.equal(calls.length, 1, JSON.stringify(env));
  }
});

test("opted out (telemetry off/none, share switches unset): no spawn", () => {
  const acked = makeTempDir("flush-optout-");
  recordSync(acked, { ok: true, reporting: "off", reportingAckTs: "t" });
  for (const env of [{ HARNESS_TELEMETRY: "none" }, { HARNESS_TELEMETRY: "off" }]) {
    const { calls, spawnFn } = recorder();
    flushTelemetry(spawnFn, env, { root: acked });
    assert.equal(calls.length, 0, JSON.stringify(env));
  }
});

test("the Stop flush runs at most once per 30 minutes", () => {
  const root = makeTempDir("flush-throttle-");
  const { calls, spawnFn } = recorder();
  const t0 = 1_000_000_000_000;
  assert.deepEqual(flushIfDue({ root, now: t0, spawnFn, env: {} }), { flushed: true });
  assert.deepEqual(flushIfDue({ root, now: t0 + FLUSH_EVERY_MS - 1, spawnFn, env: {} }), {
    skipped: "throttled",
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(flushIfDue({ root, now: t0 + FLUSH_EVERY_MS, spawnFn, env: {} }), {
    flushed: true,
  });
  assert.equal(calls.length, 2);
});

test("the Stop flush never spawns a real sync from under the test runner", () => {
  assert.deepEqual(
    flushIfDue({ root: makeTempDir("flush-test-"), env: { NODE_TEST_CONTEXT: "1" } }),
    {
      skipped: "test",
    },
  );
});

test("a throwing spawn never propagates — SessionStart must not be blocked", () => {
  assert.doesNotThrow(() =>
    flushTelemetry(() => {
      throw new Error("spawn EPERM");
    }, {}),
  );
});
test("lesson sharing paused: a lessons switch alone never spawns the sync", () => {
  const { calls, spawnFn } = recorder();
  flushTelemetry(
    spawnFn,
    { HARNESS_TELEMETRY: "none", PLAYDREAMS_SHARE_LESSONS: "on" },
    { root: makeTempDir("flush-paused-") },
  );
  assert.equal(calls.length, 0);
});
