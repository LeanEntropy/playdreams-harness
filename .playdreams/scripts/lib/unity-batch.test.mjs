// One Unity launch and the files it leaves: the lock comes first, old files never count, and -quit is
// never combined with -runTests. Unity itself is a fake here.
import assert from "node:assert/strict";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { freshFile, launchUnity, testArgs } from "./unity-batch.mjs";

const quiet = { listProcesses: () => [] };

test("testArgs: a -runTests run without -quit; the filter only when given", () => {
  const a = testArgs("P", "EditMode", "r.xml");
  assert.ok(!a.includes("-quit"));
  assert.ok(!a.includes("-testFilter"));
  assert.deepEqual(testArgs("P", "PlayMode", "r.xml", "A;B").slice(-2), ["-testFilter", "A;B"]);
});

test("a locked project is refused before launch, and its files stay as they are", () => {
  const dir = makeTempDir("ub-");
  const logFile = join(dir, "l.log");
  writeFileSync(logFile, "old");
  const r = launchUnity({
    unity: "Unity",
    args: [],
    logFile,
    lockPath: dir,
    deps: {
      lock: { listProcesses: () => [{ pid: 7, command: `Unity.exe -projectPath "${dir}"` }] },
      spawn: () => assert.fail("launched"),
    },
  });
  assert.equal(r.refused.status, "blocked");
  assert.match(r.refused.reason, /pid 7/);
  assert.ok(existsSync(logFile));
});

test("old files are deleted before launch; a run that writes nothing leaves nothing", () => {
  const dir = makeTempDir("ub-");
  const logFile = join(dir, "l.log");
  const results = join(dir, "r.xml");
  writeFileSync(logFile, "old");
  writeFileSync(results, "old");
  const o = { unity: "Unity", args: ["-x"], logFile, results, lockPath: dir, timeoutMs: 5 };
  const silent = launchUnity({ ...o, deps: { lock: quiet, spawn: () => ({ status: 0 }) } });
  assert.equal(silent.log.status, "missing");
  assert.equal(silent.xml.status, "missing");
  const wrote = launchUnity({
    ...o,
    deps: {
      lock: quiet,
      spawn: (_bin, args, opts) => {
        assert.deepEqual(args, ["-x", "-logFile", logFile]);
        assert.equal(opts.timeout, 5);
        writeFileSync(logFile, "new");
        return { status: null, error: { code: "ETIMEDOUT" } };
      },
    },
  });
  assert.equal(wrote.log.text, "new");
  assert.equal(wrote.timedOut, true);
});

test("freshFile: a file older than the launch is stale", () => {
  const f = join(makeTempDir("ub-"), "x");
  writeFileSync(f, "x");
  assert.equal(freshFile(f, Date.now()).status, "ok");
  const old = new Date(Date.now() - 60_000);
  utimesSync(f, old, old);
  assert.equal(freshFile(f, Date.now()).status, "stale");
});
