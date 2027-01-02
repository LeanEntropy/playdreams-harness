// Wave 4.2: every agent-invocable CLI in the generated scripts index records one `tool-run` row
// (via:script — or via:pipeline when it is a wrapped pipeline). The inventory is READ from the
// index's machine-readable twin (scripts-index.json), so a new indexed script without the stamp
// fails here, not in a review.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { entryScriptName, recordEntryScriptRun } from "./lib/pipeline-event.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { stampLineCount } from "./line-cap-frozen.mjs";
import { repoRoot } from "./paths.mjs";
import { buildList, LIST_REL } from "./scripts-index-build.mjs";
import { TELEMETRY_LOG } from "./telemetry.mjs";

const ROOT = repoRoot(import.meta.url);
const LIST = JSON.parse(readFileSync(join(ROOT, LIST_REL), "utf8"));

// Indexed entrypoints that deliberately carry NO stamp, each with its reason.
const EXEMPT = {
  // Spawned by the web build guard with a SCRUBBED environment; recording a run would load the
  // project's .env layers (the telemetry switch) inside the one process built never to see them.
  "lib/vite-resolve-child.mjs": "scrubbed-env child of the web build guard",
  // The stamp's own dependency (script-run -> pipeline-event -> telemetry). Stamping it would make
  // EVERY script that merely loads telemetry register a row as a library side effect, and its CLI
  // verbs (event/verdict/agent) already are telemetry rows.
  "telemetry.mjs": "in the stamp's own import graph; its CLI verbs are telemetry rows",
  // A library imported by mcp-build.mjs, not a CLI: the index lists it only because CODEX_LAUNCHER,
  // the `node -e` source Codex runs, contains `process.argv`. Stamping it would record a run each
  // time mcp-build imports it. Same exclusion as cli-help-contract and verdict-contract.
  "lib/codex-mcp-config.mjs":
    "library, not a CLI; `process.argv` is inside the Codex launcher string",
};

const rows = (root) => {
  try {
    return readFileSync(join(root, TELEMETRY_LOG), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((r) => r.kind === "tool-run");
  } catch {
    return [];
  }
};

test("scripts-index.json is the generated list (regenerate with scripts-index-build.mjs)", () => {
  const onDisk = readFileSync(join(ROOT, LIST_REL), "utf8").replaceAll("\r\n", "\n");
  assert.equal(onDisk, buildList(ROOT));
  assert.ok(LIST.entrypoints.length > 200, "the index lists the harness CLIs");
});

test("INVENTORY: every indexed entrypoint records its run (stamp or withPipelineEvent)", () => {
  const missing = [];
  const both = [];
  for (const name of LIST.entrypoints) {
    if (name in EXEMPT) continue;
    const src = readFileSync(join(ROOT, ".playdreams/scripts", name), "utf8");
    const stamped = stampLineCount(src) === 1;
    const pipeline = src.includes("withPipelineEvent(");
    if (!stamped && !pipeline) missing.push(name);
    if (stamped && pipeline) both.push(name);
  }
  assert.deepEqual(
    missing,
    [],
    'add the stamp `import "./lib/script-run.mjs";` as the first import (see lib/script-run.mjs)',
  );
  assert.deepEqual(both, [], "a pipeline-wrapped script stays via:pipeline — one row per run");
  for (const name of Object.keys(EXEMPT))
    assert.ok(LIST.entrypoints.includes(name), `${name}: exemption for a script no longer indexed`);
});

const fakeProc = (argv1) =>
  Object.assign(new EventEmitter(), { exitCode: undefined, argv: ["node", argv1] });

test("entryScriptName: harness scripts only — hooks, tests and foreign files are not tool runs", () => {
  assert.equal(entryScriptName("/r/.playdreams/scripts/jen-generate-cli.mjs"), "jen-generate-cli");
  assert.equal(
    entryScriptName("/r/.playdreams/scripts/figma/figma-export-godot.mjs"),
    "figma/figma-export-godot",
  );
  assert.equal(entryScriptName("/r/.playdreams/hooks/stop-dispatch.mjs"), null);
  assert.equal(entryScriptName("/r/.playdreams/scripts/x.test.mjs"), null);
  assert.equal(entryScriptName("/elsewhere/tool.mjs"), null);
  assert.equal(entryScriptName(undefined), null);
});

test("a hook entry that imports stamped scripts registers nothing", () => {
  const proc = fakeProc("/r/.playdreams/hooks/pretool-dispatch.mjs");
  assert.equal(recordEntryScriptRun({ proc }), false);
  assert.equal(proc.listenerCount("exit"), 0);
});

test("exit 1 records fail, 0 ok, other codes other — once per process, name + outcome only", () => {
  const root = makeTempDir("pd-sr-");
  for (const code of [1, 0, 2]) {
    const proc = fakeProc("/r/.playdreams/scripts/jen-generate-cli.mjs");
    const o = { proc, root, env: {}, clock: () => 42 };
    assert.equal(recordEntryScriptRun(o), true);
    assert.equal(recordEntryScriptRun(o), false, "a second stamped module adds no listener");
    proc.emit("exit", code);
  }
  const got = rows(root).map(({ via, name, outcome, durationMs, failReason }) => ({
    via,
    name,
    outcome,
    durationMs,
    failReason,
  }));
  const row = (outcome, failReason) => ({
    via: "script",
    name: "jen-generate-cli",
    outcome,
    durationMs: 42,
    failReason,
  });
  assert.deepEqual(got, [row("fail", "exit:1"), row("ok", undefined), row("other", "exit:2")]);
});

test("a declared verdict outcome wins over the exit code: verdict-no vs tool-failed (2.2)", async () => {
  const { declareOutcome } = await import("./lib/verdict-outcome.mjs");
  const root = makeTempDir("pd-sr-");
  for (const [outcome, reason, code] of [
    ["verdict-no", "rejected", 1],
    ["tool-failed", "godot_missing", 4],
  ]) {
    const proc = fakeProc("/r/.playdreams/scripts/jen-verdict.mjs");
    recordEntryScriptRun({ proc, root, env: {}, clock: () => 1 });
    assert.equal(declareOutcome(outcome, reason, proc), code);
    proc.emit("exit", code);
  }
  assert.deepEqual(
    rows(root).map(({ name, outcome, failReason }) => [name, outcome, failReason]),
    [
      ["jen-verdict", "verdict-no", "rejected"],
      ["jen-verdict", "tool-failed", "godot_missing"],
    ],
  );
});

test("HARNESS_TELEMETRY off writes nothing", () => {
  const root = makeTempDir("pd-sr-");
  const proc = fakeProc("/r/.playdreams/scripts/x.mjs");
  recordEntryScriptRun({ proc, root, env: { HARNESS_TELEMETRY: "0" } });
  proc.emit("exit", 1);
  assert.deepEqual(rows(root), []);
});

test("a real stamped CLI that exits 1 (or throws) records fail; text never recorded", () => {
  const root = makeTempDir("pd-sr-");
  const dir = join(root, ".playdreams", "scripts");
  mkdirSync(dir, { recursive: true });
  const lib = pathToFileURL(join(ROOT, ".playdreams/scripts/lib/pipeline-event.mjs")).href;
  const script = join(dir, "probe-cli.mjs");
  writeFileSync(
    script,
    `import { recordEntryScriptRun } from ${JSON.stringify(lib)};\n` +
      `recordEntryScriptRun({ root: ${JSON.stringify(root)}, env: {} });\n` +
      `if (process.argv[2] === "throw") throw new Error("secret message");\nprocess.exit(1);\n`,
  );
  for (const arg of ["exit", "throw"])
    spawnSync(process.execPath, [script, arg, "--prompt", "hidden"], {
      windowsHide: true,
      env: spawnEnvForTests(),
      encoding: "utf8",
    });
  assert.deepEqual(
    rows(root).map((r) => [r.via, r.name, r.outcome, r.failReason]),
    [
      ["script", "probe-cli", "fail", "exit:1"],
      ["script", "probe-cli", "fail", "exit:1"],
    ],
  );
  assert.doesNotMatch(readFileSync(join(root, TELEMETRY_LOG), "utf8"), /secret|hidden|prompt/);
});

test("a pipeline run owns its row: the script row is skipped once withPipelineEvent ran", async () => {
  const { withPipelineEvent } = await import("./lib/pipeline-event.mjs");
  const root = makeTempDir("pd-sr-");
  const proc = fakeProc("/r/.playdreams/scripts/export-smoke.mjs");
  recordEntryScriptRun({ proc, root, env: {} });
  withPipelineEvent("export-smoke", () => {}, { proc, root, env: {} });
  proc.emit("exit", 0);
  assert.deepEqual(
    rows(root).map((r) => r.via),
    ["pipeline"],
  );
});

test("a CLI spawned by a test records nothing into the real log (no explicit root)", () => {
  for (const env of [{ PLAYDREAMS_TEST_CHILD: "1" }, { NODE_TEST_CONTEXT: "child" }]) {
    const proc = Object.assign(fakeProc("/r/.playdreams/scripts/x.mjs"), { env });
    assert.equal(recordEntryScriptRun({ proc }), false);
    assert.equal(proc.listenerCount("exit"), 0);
  }
});
