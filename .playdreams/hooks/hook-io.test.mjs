import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { HARNESS_ROOT, TELEMETRY_LOG } from "../scripts/paths.mjs";
import { denyPayload, rewriteInputPayload, writeDeny, writeRewriteInput } from "./hook-io.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");

// A minimal INSTALLED-CONSUMER-PROJECT layout: `<project>/.playdreams/{scripts,hooks}` with only
// the modules stampHookLiveness actually loads. Nothing here is the harness's own repo — no
// harness-dev/, no git, no package.json — so it is exactly the tree a game project has after
// `install-into`, and a fix that only works in the dev checkout fails this test.
function consumerFixture() {
  const root = makeTempDir("ph-consumer-");
  mkdirSync(join(root, ".playdreams", "scripts"), { recursive: true });
  mkdirSync(join(root, ".playdreams", "hooks"), { recursive: true });
  mkdirSync(join(root, ".playdreams", "scripts", "lib"), { recursive: true });
  for (const [from, to] of [
    [
      join(REPO, ".playdreams", "scripts", "paths.mjs"),
      join(".playdreams", "scripts", "paths.mjs"),
    ],
    [
      join(REPO, ".playdreams", "scripts", "hook-liveness.mjs"),
      join(".playdreams", "scripts", "hook-liveness.mjs"),
    ],
    // A heartbeat and its one-shot warning latch share the same write lock.
    [
      join(REPO, ".playdreams", "scripts", "lib", "memory-lock.mjs"),
      join(".playdreams", "scripts", "lib", "memory-lock.mjs"),
    ],
    // hook-liveness.mjs states its CLI verdict through the shared contract, so the module is on
    // this hot path too. It is listed explicitly rather than copied wholesale on purpose: this
    // fixture is the enumeration of what a stamping hook actually loads, and a new dependency that
    // did not ship would fail the stamp in a real project exactly the way it fails here.
    [
      join(REPO, ".playdreams", "scripts", "verdict.mjs"),
      join(".playdreams", "scripts", "verdict.mjs"),
    ],
    [
      join(REPO, ".playdreams", "hooks", "hook-io.mjs"),
      join(".playdreams", "hooks", "hook-io.mjs"),
    ],
    // hook-liveness.mjs spawns through lib/env-child.mjs (the only child_process importer), which
    // reads the key registry to scrub secrets from the child.
    [
      join(REPO, ".playdreams", "scripts", "lib", "env-child.mjs"),
      join(".playdreams", "scripts", "lib", "env-child.mjs"),
    ],
    [
      join(REPO, ".playdreams", "scripts", "lib", "env-keys.mjs"),
      join(".playdreams", "scripts", "lib", "env-keys.mjs"),
    ],
    // env-child's shell-free launcher (spawnSyncCmd) resolves Windows .cmd shims through it.
    [
      join(REPO, ".playdreams", "scripts", "lib", "win-cmd.mjs"),
      join(".playdreams", "scripts", "lib", "win-cmd.mjs"),
    ],
    [
      join(REPO, ".playdreams", "scripts", "lib", "windows-tools.mjs"),
      join(".playdreams", "scripts", "lib", "windows-tools.mjs"),
    ],
    // hook-liveness.mjs is also a CLI, so it carries the script-run stamp; from a hook the stamp
    // loads nothing more (the entry is not a harness script).
    [
      join(REPO, ".playdreams", "scripts", "lib", "script-run.mjs"),
      join(".playdreams", "scripts", "lib", "script-run.mjs"),
    ],
  ])
    copyFileSync(from, join(root, to));
  return root;
}

// Run stampHookLiveness in a child process whose cwd is `cwd`. The runner is written INSIDE the
// fixture and imported by relative path, so module resolution goes through the fixture's own
// .playdreams/ — the same way a real hook process reaches it.
function stampFrom(root, cwd, event = "PreToolUse") {
  const runner = join(root, "run-stamp.mjs");
  writeFileSync(
    runner,
    `import { stampHookLiveness } from "./.playdreams/hooks/hook-io.mjs";\n` +
      `await stampHookLiveness(${JSON.stringify(event)});\n`,
  );
  return spawnSync(process.execPath, [runner], { windowsHide: true, cwd, encoding: "utf8" });
}

test("THE REGRESSION: a hook stamping from a nested subdirectory writes to the project root", () => {
  const root = consumerFixture();
  try {
    // The cwd a hook actually inherits: the directory the triggering tool call was in.
    const nested = join(root, "resources", "layouts", "floor_7");
    mkdirSync(nested, { recursive: true });

    const r = stampFrom(root, nested);
    assert.equal(r.status, 0, `stamp failed: ${r.stderr}`);

    const atRoot = join(root, ".playdreams", "var", "state", "hook-liveness.json");
    assert.ok(existsSync(atRoot), "liveness must land in the project's real state dir");
    assert.equal(JSON.parse(readFileSync(atRoot, "utf8")).pretool.n, 1);

    // The whole point: NOTHING under the nested dir. Before the fix, writeLiveness's
    // mkdirSync(recursive) created `<nested>/.playdreams/var/state/` here.
    assert.ok(
      !existsSync(join(nested, ".playdreams")),
      "must not create a .playdreams/ tree in the cwd",
    );
    assert.ok(!existsSync(join(root, "resources", ".playdreams")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("counters accumulate in the one root file across differing cwds", () => {
  const root = consumerFixture();
  try {
    const a = join(root, "scripts", "enemies");
    const b = join(root, "art", "sprites");
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });

    assert.equal(stampFrom(root, a, "PreToolUse").status, 0);
    assert.equal(stampFrom(root, b, "PreToolUse").status, 0);
    assert.equal(stampFrom(root, root, "Stop").status, 0);

    const rec = JSON.parse(
      readFileSync(join(root, ".playdreams", "var", "state", "hook-liveness.json"), "utf8"),
    );
    assert.equal(rec.pretool.n, 2, "both stamps hit the same record");
    assert.equal(rec.stop.n, 1);
    // pretool moved between stops, so this is not a quiet stop — the canary still reasons
    // correctly now that every writer agrees on one file.
    assert.equal(rec.quietStops, 0);
    assert.ok(!existsSync(join(a, ".playdreams")));
    assert.ok(!existsSync(join(b, ".playdreams")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an explicit root still wins over the default (stop-dispatch passes the runtime's cwd)", () => {
  const root = consumerFixture();
  const other = makeTempDir("ph-other-");
  try {
    const runner = join(root, "run-explicit.mjs");
    writeFileSync(
      runner,
      `import { stampHookLiveness } from "./.playdreams/hooks/hook-io.mjs";\n` +
        `await stampHookLiveness("Stop", ${JSON.stringify(other)});\n`,
    );
    const r = spawnSync(process.execPath, [runner], {
      windowsHide: true,
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(other, ".playdreams", "var", "state", "hook-liveness.json")));
    assert.ok(!existsSync(join(root, ".playdreams", "var", "state", "hook-liveness.json")));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test("the canary FAILS OPEN — a broken/absent hook-liveness module never throws", async () => {
  const root = consumerFixture();
  try {
    // Delete the module stampHookLiveness dynamically imports: the try/catch swallow must hold,
    // because this runs inside every PreToolUse gate and may never affect its outcome.
    rmSync(join(root, ".playdreams", "scripts", "hook-liveness.mjs"));
    const r = stampFrom(root, root);
    assert.equal(r.status, 0, `must exit cleanly, got ${r.status}: ${r.stderr}`);
    assert.equal(r.stdout, "", "the canary must never write to stdout (it would corrupt a deny)");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── THE SUITE MUST NOT WRITE INTO THE HARNESS'S OWN TELEMETRY LOG ────────────
// logHookGateEvent defaults its root to HARNESS_ROOT (correct — a hook's cwd is the
// triggering tool call's directory, and a "." default scattered var/tracking/ trees
// through consumer projects). The consequence was that every hook test spawning the
// real dispatcher appended a `hookgate` row to THIS repo's production telemetry.jsonl:
// 278 of 290 local blocks turned out to be fixture paths, and `--timing` was reading
// the test suite. The guard is in telemetry.mjs appendEvent, keyed on Node's own
// NODE_TEST_CONTEXT, which a spawned hook inherits.
const realLogSize = () => {
  try {
    return statSync(join(HARNESS_ROOT, TELEMETRY_LOG)).size;
  } catch {
    return 0;
  }
};

// The liveness canary has the same trap: pretool-dispatch stamps HARNESS_ROOT, so every test that
// spawned the real dispatcher bumped THIS repo's var/state/hook-liveness.json (A20).
const realLiveness = () => {
  try {
    return readFileSync(
      join(HARNESS_ROOT, ".playdreams", "var", "state", "hook-liveness.json"),
      "utf8",
    );
  } catch {
    return "";
  }
};

// `env` is the child's environment: undefined inherits NODE_TEST_CONTEXT; spawnEnvForTests strips
// it (so a child `node --test` reports failures) and marks the child PLAYDREAMS_TEST_CHILD instead.
function assertGateHookLeavesRealLogAlone(env) {
  const DISPATCHER = join(HERE, "pretool-dispatch.mjs");
  const before = realLogSize();
  const livenessBefore = realLiveness();
  const tmp = makeTempDir("ph-telemetry-");
  try {
    // A template-scan block — the exact payload that logged 55 `scripts/brand-new.gd`
    // rows into the production log.
    const state = join(tmp, ".playdreams", "var", "state");
    mkdirSync(state, { recursive: true });
    writeFileSync(
      join(state, "scope-state.json"),
      JSON.stringify({ engine: { engine: "godot" }, templateScan: { status: "pending" } }),
    );
    const r = spawnSync(process.execPath, [DISPATCHER], {
      windowsHide: true,
      cwd: tmp,
      env,
      input: JSON.stringify({
        tool_name: "Write",
        tool_input: { file_path: "scripts/brand-new.gd", content: "extends Node\n" },
      }),
      encoding: "utf8",
    });
    // The gate must still FIRE — isolation may not be bought by disarming the hook.
    assert.match(
      JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason,
      /Template scan not recorded/,
    );
    assert.equal(realLogSize(), before, "the harness's production telemetry.jsonl must not grow");
    assert.equal(realLiveness(), livenessBefore, "nor may the repo's own hook-liveness.json move");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("THE REGRESSION: a gate hook spawned by a test never appends to the repo's real telemetry log", () => {
  assertGateHookLeavesRealLogAlone(undefined);
});

test("a hook spawned through spawnEnvForTests (no NODE_TEST_CONTEXT) leaves the real log alone too", () => {
  const env = spawnEnvForTests();
  assert.equal(env.NODE_TEST_CONTEXT, undefined);
  assertGateHookLeavesRealLogAlone(env);
});

test("the deny contract is unchanged by the root fix", () => {
  const p = denyPayload("nope");
  assert.equal(p.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(p.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(p.hookSpecificOutput.permissionDecisionReason, "nope");
  let out = "";
  writeDeny("because", { write: (s) => (out += s) });
  assert.deepEqual(JSON.parse(out), denyPayload("because"));
});

test("a rewrite payload carries updatedInput and NO permission decision (never widens permissions)", () => {
  const ti = { subagent_type: "civi", prompt: "x" };
  const p = rewriteInputPayload(ti);
  assert.deepEqual(p, { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: ti } });
  assert.equal("permissionDecision" in p.hookSpecificOutput, false);
  let out = "";
  writeRewriteInput(ti, { write: (s) => (out += s) });
  assert.deepEqual(JSON.parse(out), p);
});
