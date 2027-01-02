// run-smoke timeout + polish contract (I055 family, I165, I323, I329). Imported by
// run-smoke.test.mjs so the batch Verify command runs it; kept separate for the 300-line cap.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { timeLimits } from "./lib/time-limits.mjs";
import {
  DEFAULT_BOOT_SMOKE,
  DEFAULT_SMOKE_TIMEOUT_MS,
  DEFAULT_SUITE_TIMEOUT_MS,
  DEFAULT_TEST_SUITE,
  parseSmokeProgress,
  runSmoke,
} from "./run-smoke.mjs";
import { emitSmokeResult, resolveSmokeArgs } from "./run-smoke-cli.mjs";

// A fake Godot that prints `lines` lines and never exits on its own; kill() closes it and the
// close is recorded so the test can prove no child is left running.
function hangingChild(lines = 100) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.closed = false;
  child.on("close", () => {
    child.closed = true;
  });
  child.kill = () => {
    child.killed = true;
    setImmediate(() => child.emit("close", null));
    return true;
  };
  setImmediate(() => {
    const body = Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join("\n");
    child.stdout.emit("data", Buffer.from(`${body}\n`));
  });
  return child;
}

function closingChild(code = 0) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  setImmediate(() => child.emit("close", code));
  return child;
}

test("timeout: the hung child is killed and the result carries status, elapsedMs and a 40-line tail", async () => {
  const children = [];
  const spawnFn = (_bin, args) => {
    // The --import warmup closes normally; the GUT run hangs.
    const c = args.includes("--import") ? closingChild(0) : hangingChild(100);
    children.push(c);
    return c;
  };
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/p",
    testPathOrDir: DEFAULT_BOOT_SMOKE,
    timeoutMs: 50,
    spawnFn,
    existsFn: () => true,
  });
  const gut = children[1];
  assert.equal(gut.killed, true, "kill() must be called on timeout");
  assert.equal(r.status, "timeout");
  assert.equal(r.ok, false);
  assert.ok(r.elapsedMs >= 50, `elapsedMs=${r.elapsedMs}`);
  assert.equal(r.tail.length, 40);
  assert.deepEqual(
    r.tail,
    Array.from({ length: 40 }, (_, i) => `line ${i + 61}`),
  );
  assert.equal(r.output, undefined, "a timeout carries the tail, never the whole output");
  const parsed = JSON.parse(JSON.stringify(r));
  assert.equal(typeof parsed, "object");
  assert.ok(!Array.isArray(parsed));
  await new Promise((res) => setImmediate(res));
  assert.equal(gut.closed, true, "no child may be left running");
});

test("timeout defaults: the suite gets the total limit, the boot smoke one game start, --timeout-ms overrides", () => {
  assert.equal(DEFAULT_SUITE_TIMEOUT_MS, timeLimits().totalMs);
  assert.equal(DEFAULT_SMOKE_TIMEOUT_MS, timeLimits().startMs);
  const suite = resolveSmokeArgs(["--record-tests"]);
  assert.equal(suite.testPathOrDir, DEFAULT_TEST_SUITE);
  assert.equal(suite.timeoutMs, DEFAULT_SUITE_TIMEOUT_MS);
  const boot = resolveSmokeArgs([]);
  assert.equal(boot.testPathOrDir, DEFAULT_BOOT_SMOKE);
  assert.equal(boot.timeoutMs, DEFAULT_SMOKE_TIMEOUT_MS);
  assert.equal(resolveSmokeArgs(["--timeout-ms", "2500"]).timeoutMs, 2500);
  assert.equal(resolveSmokeArgs(["--record-tests", "--timeout-ms", "7"]).timeoutMs, 7);
});

test("progress floor: only the boot smoke requires it; a single non-boot test file does not", () => {
  assert.equal(resolveSmokeArgs([]).requireProgress, true);
  assert.equal(resolveSmokeArgs(["res://tests/unit/test_board.gd"]).requireProgress, false);
  assert.equal(resolveSmokeArgs(["--record-tests"]).requireProgress, false);
  assert.equal(
    resolveSmokeArgs(["res://tests/integration/test_boot_smoke.gd"]).requireProgress,
    true,
  );
  // A flag value is never mistaken for the target.
  assert.equal(resolveSmokeArgs(["--timeout-ms", "9000"]).testPathOrDir, DEFAULT_BOOT_SMOKE);
});

test("an ANSI-coloured [SMOKE-PROGRESS] line is parsed", () => {
  const out = "\u001b[0m\u001b[32m[SMOKE-PROGRESS] screens=3 stateDelta=true\u001b[0m\n";
  assert.deepEqual(parseSmokeProgress(out), { found: true, screens: 3, stateDelta: true });
});

test("I329: warnings go to stderr, stdout is exactly one JSON object", () => {
  const out = [];
  const err = [];
  emitSmokeResult(
    {
      ok: true,
      status: "ran",
      warning: "boot-smoke emitted no [SMOKE-PROGRESS] line",
      note: "a note",
      warnings: { ok: false, offenders: ["WARNING: x"], dataErrors: ["bad entry"] },
    },
    { recordWrite: { ok: false, error: "disk" } },
    { log: (s) => out.push(s), error: (s) => err.push(s) },
  );
  assert.equal(out.length, 1);
  const parsed = JSON.parse(out[0]);
  assert.equal(parsed.status, "ran");
  assert.ok(err.length >= 4);
  assert.ok(err.every((l) => l.startsWith("[run-smoke]")));
});

// B07 (I275/I022): the warmup import has its OWN budget and an incomplete pass is unverifiable.
function slowClosingChild(ms, code = 0) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  setTimeout(() => child.emit("close", code), ms);
  return child;
}

test("B07: the import timeout is independent of the run timeout", async () => {
  const calls = [];
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/p",
    testPathOrDir: "res://x.gd",
    timeoutMs: 30, // the RUN budget is shorter than the import — the import must not inherit it
    importTimeoutMs: 5000,
    existsFn: () => true,
    spawnFn: (_bin, args) => {
      calls.push(args);
      return args.includes("--import") ? slowClosingChild(80) : closingChild(0);
    },
  });
  assert.equal(calls.length, 2, "the 80 ms import completed and the GUT run followed");
  assert.notEqual(r.status, "import_unverifiable");
  assert.notEqual(r.status, "timeout");
});

test("B07: a non-zero import exit stops the smoke as import_unverifiable, GUT never spawned", async () => {
  const calls = [];
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/p",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn: (_bin, args) => {
      calls.push(args);
      return closingChild(args.includes("--import") ? 1 : 0);
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(r.status, "import_unverifiable");
  assert.equal(r.ok, false);
  assert.equal(r.import.verdict, "unverifiable");
  assert.equal(resolveSmokeArgs(["--import-timeout-ms", "9000"]).importTimeoutMs, 9000);
});
