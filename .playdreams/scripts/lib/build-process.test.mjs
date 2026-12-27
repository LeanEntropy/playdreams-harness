import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildFile, endBuild, forgetBuild, runningBuild } from "./build-process.mjs";
import { spawn } from "./env-child.mjs";
import { linuxBtimeMs, startMsOf } from "./permission-mode.mjs";
import { pidAlive, readIdentitySync } from "./proc-identity.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function noted(t, change = (n) => n) {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => child.kill());
  const home = makeTempDir("buildproc-");
  const started = startMsOf(readIdentitySync(child.pid), { btimeMs: linuxBtimeMs() });
  mkdirSync(dirname(buildFile(home)), { recursive: true });
  writeFileSync(buildFile(home), JSON.stringify(change({ pid: child.pid, started })));
  return { home, child };
}

test("the noted process is found while it runs, and can be ended", async (t) => {
  const { home, child } = noted(t);
  assert.equal(runningBuild(home).pid, child.pid);
  assert.equal(await endBuild(home), true);
  for (let n = 0; n < 50 && pidAlive(child.pid); n++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(runningBuild(home), null);
  forgetBuild(buildFile(home));
  assert.equal(existsSync(join(home, "builds/.android-build")), false);
});

test("another program that got the same process ID is neither waited for nor ended", async (t) => {
  const { home, child } = noted(t, (n) => ({ ...n, started: n.started - 5000 }));
  assert.equal(runningBuild(home), null);
  assert.equal(await endBuild(home), true);
  assert.equal(pidAlive(child.pid), true);
});

test("one that cannot be told apart is waited for, but never ended", async (t) => {
  const { home, child } = noted(t, ({ pid }) => ({ pid, started: null }));
  assert.equal(runningBuild(home).pid, child.pid);
  assert.equal(await endBuild(home), false);
  assert.equal(pidAlive(child.pid), true);
});

test("no note, or one that was cut short, is no build", () => {
  const home = makeTempDir("buildproc-");
  assert.equal(runningBuild(home), null);
  mkdirSync(dirname(buildFile(home)), { recursive: true });
  writeFileSync(buildFile(home), '{"pid":');
  assert.equal(runningBuild(home), null);
});
