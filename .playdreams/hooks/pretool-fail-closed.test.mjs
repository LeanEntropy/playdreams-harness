// @policy-test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { reserve } from "../scripts/sprite-studio-budget.mjs";
import { readEvents } from "../scripts/sprite-studio-ledger.mjs";
import { paths } from "../scripts/sprite-studio-paths.mjs";
import { decide as budget } from "./budget-guard.mjs";
import { denyPayload, MALFORMED, readStdinJson } from "./hook-io.mjs";
import { checksFor, dispatch } from "./pretool-dispatch.mjs";
import { decide as release } from "./release-guard.mjs";

const bash = { tool_name: "Bash", tool_input: { command: "x" } };
const crash = () => {
  throw new Error("private detail");
};

function assertOverride(reason) {
  assert.match(reason, /user.*!.*terminal/i);
  assert.doesNotMatch(reason, /private detail|[\r\n]/);
}

test("a protected check that throws denies the action", () => {
  const result = dispatch(bash, [{ name: "budget-guard", protected: true, run: crash }]);
  assert.equal(result.block, true);
  assert.match(result.message, /^BLOCKED \(budget-guard\): guard error/);
  assertOverride(result.message);
});

for (const name of [
  "block-secret-reads",
  "studio-secret-gate",
  "budget-guard",
  "release-guard",
  // H1: the owner-authority shell guards deny on a crash too (a parser crash once let it through).
  "codex-exec-guard",
  "codex-models-guard",
  "compat-policy-guard",
  "self-unlock-guard", // M5
]) {
  test(`${name} is protected in the real check list`, () => {
    const check = checksFor(bash).find((c) => c.name === name);
    const result = dispatch(bash, [{ ...check, run: crash }]);
    assert.equal(result.block, true);
    assert.equal(result.gate, name);
    assertOverride(result.message);
  });
}

test("a crashed ordinary check still lets later checks decide", () => {
  const result = dispatch(bash, [
    { name: "ordinary", run: crash },
    { name: "later", run: () => ({ block: true, reason: "later denial" }) },
  ]);
  assert.equal(result.gate, "later");
});

for (const [name, decide] of [
  ["budget-guard", budget],
  ["release-guard", release],
]) {
  test(`${name} denies an internal exception with code error`, () => {
    const result = decide(new Proxy({}, { get: crash }));
    assert.equal(result.block, true);
    assert.equal(result.code, "error");
    assert.ok(result.reason.includes(name));
    assertOverride(result.reason);
  });
}

const dispatcher = fileURLToPath(new URL("./pretool-dispatch.mjs", import.meta.url));
function runDispatcher(input) {
  const cwd = makeTempDir("pretool-error-");
  const r = spawnSync(process.execPath, [dispatcher], {
    windowsHide: true,
    cwd,
    env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: cwd },
    input,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

function assertDenied(input, pattern) {
  const stdout = runDispatcher(input);
  assert.notEqual(stdout, "", "expected a deny payload on stdout");
  const payload = JSON.parse(stdout);
  const reason = payload.hookSpecificOutput.permissionDecisionReason;
  assert.deepEqual(payload, denyPayload(reason));
  assert.match(reason, pattern);
  assertOverride(reason);
}

const truncated = '{"tool_name":"Bash","tool_input":{"command":"private detail"';
test("truncated Bash stdin produces a deny payload without echoing the command", () => {
  assertDenied(truncated, /malformed/i);
});

test("a routing exception produces a deny payload", () => {
  // String(tool_name) throws before any core can run.
  assertDenied('{"tool_name":{"toString":null}}', /pretool-dispatch/);
});

test("only unreadable JSON carries a frozen, symbol-marked copy of the input", async () => {
  const read = (s) => readStdinJson(Readable.from([s]));
  assert.deepEqual(await read(""), {});
  assert.deepEqual(await read('{"raw":"x"}'), { raw: "x" });
  const bad = await read(truncated);
  assert.equal(bad.raw, truncated);
  assert.ok(Object.isFrozen(bad));
  assert.equal(typeof MALFORMED, "symbol");
  assert.equal(bad[MALFORMED], true);
  assert.equal(dispatch(bad, []).block, true);
});

test("empty stdin and an empty payload are still allowed", () => {
  assert.equal(runDispatcher(""), "");
  assert.equal(runDispatcher("{}"), "");
});

function unreadableLedger() {
  const root = makeTempDir("unreadable-ledger-");
  mkdirSync(paths(root).ledgerEvents, { recursive: true });
  return root;
}

test("only a missing ledger counts as empty", () => {
  assert.deepEqual(readEvents(makeTempDir("missing-ledger-")), []);
  const root = unreadableLedger();
  assert.throws(() => readEvents(root), {
    code: "LEDGER_UNREADABLE",
    message: /user.*!.*terminal/i,
  });
});

test("an unreadable ledger refuses a paid reservation before allocation", () => {
  const root = unreadableLedger();
  assert.throws(
    () =>
      reserve(root, {
        operationId: "op_test",
        idempotencyKey: "k_test",
        count: 1,
        worstCaseUsd: 0.1,
        approved: true,
        allocate: () => assert.fail("allocated before verifying the ledger"),
      }),
    { code: "LEDGER_UNREADABLE" },
  );
});
