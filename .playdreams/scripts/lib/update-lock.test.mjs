// The project-wide update lock: exclusive across processes, re-entrant within one, and a dead or
// stale holder never wedges the next update.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";
import { acquireUpdateLock, LOCK_STALE_MS, UPDATE_LOCK } from "./update-lock.mjs";

test("empty or malformed lock stays held until its mtime is stale", () => {
  const root = makeTempDir("update-lock-incomplete-");
  const p = join(root, UPDATE_LOCK);
  mkdirSync(dirname(p), { recursive: true });
  for (const bytes of ["", "{", "{}"]) {
    writeFileSync(p, bytes);
    const busy = acquireUpdateLock(root, { pid: process.ppid });
    assert.equal(busy.held, true, "a fresh incomplete lock must stay held");
    assert.equal(readFileSync(p, "utf8"), bytes);
    const old = (Date.now() - LOCK_STALE_MS - 60_000) / 1000;
    utimesSync(p, old, old);
    const next = acquireUpdateLock(root, { pid: process.ppid });
    assert.equal(next.reentrant, false);
    next.release();
    assert.deepEqual(readdirSync(dirname(p)), []);
  }
});

test("a publisher paused for 10 s before link keeps contenders out", {
  timeout: 30000,
}, async (t) => {
  const root = makeTempDir("update-lock-publish-");
  const p = join(root, UPDATE_LOCK);
  const code = `
    import fs from "node:fs";
    import { acquireUpdateLock } from ${JSON.stringify(new URL("./update-lock.mjs", import.meta.url))};
    const lock = acquireUpdateLock(process.cwd(), {
      holder: "child",
      fs: { ...fs, linkSync(tmp, path) {
        process.send({ stage: "ready", tmp, path });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);
        fs.linkSync(tmp, path);
      } },
    });
    process.send({ stage: "published" });
    process.once("message", () => { lock.release(); process.disconnect(); });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
    cwd: root,
    windowsHide: true,
    env: spawnEnvForTests(),
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  const [ready] = await once(child, "message");
  assert.equal(ready.stage, "ready", "a complete temp file must precede publication");
  assert.equal(ready.path, p);
  assert.equal(dirname(ready.tmp), dirname(p));
  const bytes = readFileSync(ready.tmp, "utf8");
  assert.equal(JSON.parse(bytes).pid, child.pid);
  const published = once(child, "message");
  for (let i = 0; i < 10; i++) {
    assert.equal(existsSync(p), false, "no partial lock is visible");
    const other = acquireUpdateLock(root);
    assert.equal(other.held, true, "the paused publisher owns the reservation");
    assert.equal(readFileSync(ready.tmp, "utf8"), bytes);
    if (i < 9) await delay(1000);
  }
  assert.equal((await published)[0].stage, "published");
  assert.equal(readFileSync(p, "utf8"), bytes);
  assert.equal(acquireUpdateLock(root).held, true);
  assert.deepEqual(readdirSync(dirname(p)), ["update.lock"]);
  const exited = once(child, "exit");
  child.send("release");
  assert.equal((await exited)[0], 0);
  assert.deepEqual(readdirSync(dirname(p)), []);
});

test("exclusive against a live holder; re-entrant for the same process; released by the outer holder", () => {
  const root = makeTempDir("update-lock-");
  const a = acquireUpdateLock(root, { holder: "update-harness" });
  assert.equal(a.reentrant, false);
  const inner = acquireUpdateLock(root, { holder: "migration" });
  assert.equal(inner.reentrant, true, "the migration inside an update does not deadlock");
  inner.release();
  assert.ok(existsSync(join(root, UPDATE_LOCK)), "an inner release leaves the outer lock");
  const other = acquireUpdateLock(root, { holder: "apply", pid: process.ppid });
  assert.equal(other.held, true, "another live process is refused");
  assert.equal(other.holder.holder, "update-harness");
  a.release();
  assert.ok(!existsSync(join(root, UPDATE_LOCK)));
});

test("a lock left by a dead process, or older than the stale timeout, is broken once", () => {
  const root = makeTempDir("update-lock-stale-");
  const p = join(root, UPDATE_LOCK);
  acquireUpdateLock(root).release();
  writeFileSync(p, JSON.stringify({ pid: 2 ** 30, holder: "crashed" }));
  const a = acquireUpdateLock(root, { holder: "next", pid: process.ppid });
  assert.equal(a.held, undefined, "dead holder: taken over");
  a.release();
  writeFileSync(p, JSON.stringify({ pid: process.pid, holder: "old" }));
  const old = (Date.now() - LOCK_STALE_MS - 60_000) / 1000;
  utimesSync(p, old, old);
  const b = acquireUpdateLock(root, { holder: "next", pid: process.ppid });
  assert.equal(b.held, undefined, "stale lock: taken over even though its pid is alive");
  b.release();
});
