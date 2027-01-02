import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT, RUN_LOG } from "./paths.mjs";
import {
  appendRun,
  LOG_PATH,
  makeEntry,
  readRuns,
  summarize,
  writesLiveLogUnderTest,
} from "./run-log.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "run-log.mjs");
const runCli = (...args) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", windowsHide: true });

test("makeEntry fills defaults and stamps ts", () => {
  const e = makeEntry(
    {
      role: "dev-worker",
      model: "sonnet",
      taskType: "implement",
      task: "player movement",
      outcome: "pass",
    },
    () => "T",
  );
  assert.equal(e.ts, "T");
  assert.equal(e.outcome, "pass");
  assert.equal(e.durationMs, 0);
});

test("makeEntry carries optional telemetry fields and stays backward-compatible", () => {
  const e = makeEntry(
    {
      role: "dev-worker",
      model: "sonnet",
      taskType: "implement",
      outcome: "pass",
      lane: "production",
      stage: "4-impl",
      featureId: "F12",
      storyId: "S3",
      dispatchId: "d-abc",
      parentDispatchId: "d-root",
      inputTokens: 1000,
      outputTokens: 500,
      estimatedCostUsd: 0.012,
      verificationArtifacts: ["tests/...", ".export/android/dbg.apk"],
      reworkCount: 1,
    },
    () => "T",
  );
  assert.equal(e.featureId, "F12");
  assert.equal(e.inputTokens, 1000);
  assert.deepEqual(e.verificationArtifacts, ["tests/...", ".export/android/dbg.apk"]);
  // omitted optional fields are absent (not present-as-null) so old rows stay byte-identical
  const bare = makeEntry(
    { role: "r", model: "haiku", taskType: "validation", outcome: "pass" },
    () => "T",
  );
  assert.equal("featureId" in bare, false);
  assert.equal("inputTokens" in bare, false);
  assert.equal("costUnpriced" in bare, false);
  const unpriced = makeEntry(
    {
      role: "r",
      model: "inherit",
      taskType: "dispatch",
      outcome: "unverified",
      costUnpriced: true,
    },
    () => "T",
  );
  assert.equal(unpriced.costUnpriced, true, "an unpriced dispatch keeps its flag on disk");
});

test("makeEntry rejects unknown outcome, naming the flag and the legal set", () => {
  // Agents guessed "completed"/"success"/"done" against a bare `Invalid outcome: done`.
  for (const bad of ["ok", "completed", "success", "done", undefined]) {
    assert.throws(
      () =>
        makeEntry(
          { role: "x", model: "opus", taskType: "gdd", task: "t", outcome: bad },
          () => "T",
        ),
      (err) => {
        assert.match(err.message, /^--outcome:/);
        assert.match(err.message, /pass, fail, partial, unreviewed/);
        assert.match(err.message, /"unreviewed" is set by the dispatch hook/);
        assert.ok(err.message.includes(JSON.stringify(bad ?? null)), err.message);
        return true;
      },
    );
  }
});

test("makeEntry names the missing flag for role and model", () => {
  assert.throws(() => makeEntry({ model: "opus", outcome: "pass" }), /^Error: --role: required/);
  assert.throws(() => makeEntry({ role: "civi", outcome: "pass" }), /^Error: --model: required/);
});

test("CLI rejects a bad --outcome with a usage message and exit 1 — no stack trace", () => {
  const r = runCli("add", "--role", "art-director", "--model", "opus", "--outcome", "completed");
  assert.equal(r.status, 1, `stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stderr, /--outcome: invalid value "completed"/);
  assert.match(r.stderr, /pass, fail, partial, unreviewed/);
  assert.match(r.stderr, /usage: run-log\.mjs/);
  assert.doesNotMatch(r.stderr, /^\s+at /m, "a Node stack trace leaked to stderr");
  assert.equal(r.stdout, "");
});

test("CLI rejects a missing --role and an unknown subcommand with exit 1", () => {
  const missing = runCli("add", "--model", "opus", "--outcome", "pass");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--role: required/);
  assert.doesNotMatch(missing.stderr, /^\s+at /m);

  const unknown = runCli("frobnicate");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /usage: run-log\.mjs/);
});

test("CLI --help prints the usage (with the enum) on stdout and exits 0", () => {
  const r = runCli("--help");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /pass, fail, partial, unreviewed/);
});

test("summarize computes per-model and per-taskType pass rates", () => {
  const rows = [
    { model: "sonnet", taskType: "implement", outcome: "pass" },
    { model: "sonnet", taskType: "implement", outcome: "fail" },
    { model: "haiku", taskType: "validation", outcome: "pass" },
    { model: "opus", taskType: "review", outcome: "partial" },
  ];
  const sum = summarize(rows);
  assert.equal(sum.byModel.sonnet.total, 2);
  assert.equal(sum.byModel.sonnet.pass, 1);
  assert.equal(sum.byModel.sonnet.passRate, 0.5);
  assert.equal(sum.byTaskType.validation.passRate, 1);
  assert.equal(sum.byModel.opus.partial, 1);
  assert.equal(sum.byModel.opus.passRate, 0);
});

test("blocked/escalated pass through as optional fields; absent = omitted (B8)", () => {
  const e = makeEntry(
    { role: "dev", model: "sonnet", taskType: "implement", outcome: "fail", blocked: true },
    () => "T",
  );
  assert.equal(e.blocked, true);
  assert.ok(!("escalated" in e), "absent flag stays off the row");
  const e2 = makeEntry(
    { role: "dev", model: "opus", taskType: "implement", outcome: "pass", escalated: true },
    () => "T",
  );
  assert.equal(e2.escalated, true);
  assert.ok(!("blocked" in e2));
});

test("LOG_PATH is absolute and rooted at the harness install, not at cwd", () => {
  // appendRun defaults to LOG_PATH and does mkdirSync(dirname, {recursive:true}). When this was
  // the bare relative RUN_LOG, the PostToolUse(Task) hook — whose cwd is the triggering tool
  // call's directory — created a `.playdreams/var/tracking/` tree wherever it happened to be.
  assert.ok(isAbsolute(LOG_PATH), `expected an absolute path, got "${LOG_PATH}"`);
  assert.equal(LOG_PATH, join(HARNESS_ROOT, RUN_LOG));
  assert.ok(LOG_PATH.replaceAll("\\", "/").endsWith(RUN_LOG));
});

test("appendRun writes to the path it is given, and creates only that tree", () => {
  const root = makeTempDir("ph-runlog-");
  try {
    const p = join(root, RUN_LOG);
    appendRun({ role: "civi", model: "opus", taskType: "gdd", outcome: "pass" }, p);
    assert.equal(readRuns(p).length, 1);
    assert.ok(existsSync(join(root, ".playdreams", "var", "tracking")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Regression (2026-11-07): tests spawning the real log-dispatch hook leaked 331 fake `dispatch:*` rows
// into the live model-runs.jsonl. Under node --test, a dispatch must write nothing to the live log.
test("a test-run dispatch through the real hook writes nothing to the live tracking log", () => {
  const root = makeTempDir("ph-runlog-leak-");
  const hook = join(HARNESS_ROOT, ".playdreams/hooks/log-dispatch.mjs");
  const liveHas = (id) => existsSync(LOG_PATH) && readFileSync(LOG_PATH, "utf8").includes(id);
  try {
    for (const [label, env] of [
      ["NODE_TEST_CONTEXT inherited", { ...process.env, NODE_TEST_CONTEXT: "child-v8" }],
      ["spawnEnvForTests child", spawnEnvForTests()],
    ]) {
      const id = `toolu_leakprobe_${process.pid}_${label.length}`;
      const r = spawnSync(process.execPath, [hook], {
        cwd: root,
        env: { ...env, HARNESS_PROJECT_DIR: root },
        input: JSON.stringify({
          hook_event_name: "PostToolUse",
          cwd: root,
          tool_name: "Task",
          tool_use_id: id,
          tool_input: { subagent_type: "jen", prompt: "work" },
          tool_response: "done",
        }),
        encoding: "utf8",
        windowsHide: true,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(liveHas(id), false, `${label}: leaked into ${LOG_PATH}`);
    }
    assert.equal(writesLiveLogUnderTest(LOG_PATH, {}), false, "production still writes");
    assert.equal(writesLiveLogUnderTest(join(root, RUN_LOG), { NODE_TEST_CONTEXT: "x" }), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("makeEntry keeps the dispatched agentId (gallery checkout labels), omits it when absent", () => {
  const base = { role: "dispatch:x", model: "opus", taskType: "dispatch", outcome: "unreviewed" };
  assert.equal(makeEntry({ ...base, agentId: "a1b2c3" }, () => "T").agentId, "a1b2c3");
  assert.equal("agentId" in makeEntry(base, () => "T"), false);
});

// Phase 2.1: a model-runs row carries the release and the producing role's revision.
test("appendRun stamps harnessVersion and the role revision of the producing agent", () => {
  const root = makeTempDir("run-log-stamp-");
  const path = join(root, RUN_LOG);
  try {
    const base = { model: "opus", taskType: "dispatch", outcome: "pass" };
    const civi = appendRun({ ...base, role: "dispatch:civi" }, path);
    const gp = appendRun({ ...base, role: "dispatch:general-purpose" }, path);
    assert.match(civi.harnessVersion, /^\d+\.\d+\.\d+/);
    assert.match(civi.roleRev, /^[0-9a-f]{12}$/);
    assert.equal(gp.roleRev, "none");
    const rows = readRuns(path);
    assert.equal(rows[0].roleRev, civi.roleRev);
    assert.equal(rows[1].harnessVersion, civi.harnessVersion);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Phase 2.3: the independent verdict on one attempt, and the refusal of a self-verdict.
test("verdict CLI: writes an independent verdict; refuses --by self and a missing artifact", () => {
  const ok = runCli(
    "verdict",
    "--attempt",
    "toolu_x",
    "--outcome",
    "pass",
    "--by",
    "review",
    "--artifact",
    "a.mjs",
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /verdict pass by review on toolu_x/);
  const self = runCli(
    "verdict",
    "--attempt",
    "toolu_x",
    "--outcome",
    "pass",
    "--by",
    "self",
    "--artifact",
    "a",
  );
  assert.equal(self.status, 1);
  assert.match(self.stderr, /claim, never a verdict/);
  const noArt = runCli("verdict", "--attempt", "toolu_x", "--outcome", "pass", "--by", "review");
  assert.equal(noArt.status, 1);
  assert.match(noArt.stderr, /--artifact/);
});

test("attempt rows carry their attempt fields through makeEntry", () => {
  const e = makeEntry(
    {
      role: "dispatch:x",
      model: "opus",
      outcome: "cancelled",
      phase: "end",
      attemptId: "t1",
      terminal: "cancelled",
    },
    () => "T",
  );
  assert.equal(e.phase, "end");
  assert.equal(e.attemptId, "t1");
  assert.equal(e.terminal, "cancelled");
});
