// One detached scheduler launch per SessionStart process, whoever asks first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchScheduler, resetLaunchForTests, SCHEDULER } from "./refresh-launch.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("launchScheduler: spawns node on refresh-scheduler.mjs detached, once per process", () => {
  resetLaunchForTests();
  const calls = [];
  const spawnFn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { unref() {} };
  };
  assert.equal(launchScheduler("/p", { spawnFn }), true);
  assert.equal(launchScheduler("/p", { spawnFn }), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.deepEqual(calls[0].args, [SCHEDULER, "--run", "--root", "/p"]);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.stdio, "ignore");
  assert.match(SCHEDULER, /refresh-scheduler\.mjs$/);
  resetLaunchForTests();
});

test("launchScheduler: a test never starts the real refresh, which asks npm and GitHub", () => {
  resetLaunchForTests();
  assert.ok(process.env.NODE_TEST_CONTEXT);
  assert.equal(launchScheduler(makeTempDir("refresh-launch-")), false);
  resetLaunchForTests();
});
