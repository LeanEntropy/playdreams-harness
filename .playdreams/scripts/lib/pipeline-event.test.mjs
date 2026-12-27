// Wave 2.1: withPipelineEvent writes ONE `tool-run` row per pipeline run, before any process.exit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TELEMETRY_LOG } from "../telemetry.mjs";
import {
  outcomeOfExit,
  reasonOfError,
  recordToolRun,
  withPipelineEvent,
} from "./pipeline-event.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const SCRIPTS = join(fileURLToPath(new URL(".", import.meta.url)), "..");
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
const fakeProc = () => Object.assign(new EventEmitter(), { exitCode: undefined });
const ticking = () => {
  let t = 1000;
  return () => (t += 5);
};
const opts = (root, extra = {}) => ({
  root,
  env: {},
  proc: fakeProc(),
  clock: ticking(),
  ...extra,
});

test("a sync run that returns writes one ok row with name, via and duration", () => {
  const root = makeTempDir("pd-pe-");
  assert.equal(
    withPipelineEvent("blender-sprites", () => 7, opts(root)),
    7,
  );
  const [r, ...more] = rows(root);
  assert.equal(more.length, 0);
  assert.equal(r.via, "pipeline");
  assert.equal(r.name, "blender-sprites");
  assert.equal(r.outcome, "ok");
  assert.equal(r.durationMs, 5);
  assert.equal(r.failReason, undefined);
});

test("a throw records fail with a text-free reason and is rethrown", () => {
  const root = makeTempDir("pd-pe-");
  const boom = () => {
    throw new Error("secret /home/someone/game path");
  };
  assert.throws(() => withPipelineEvent("store-deploy", boom, opts(root)), /secret/);
  const [r] = rows(root);
  assert.equal(r.outcome, "fail");
  assert.equal(r.failReason, "Error");
  assert.doesNotMatch(JSON.stringify(r), /secret|home/);
});

test("an async rejection records fail with the error code", async () => {
  const root = makeTempDir("pd-pe-");
  const err = Object.assign(new Error("x"), { code: "ENOENT" });
  await assert.rejects(
    withPipelineEvent("run-web-smoke", async () => Promise.reject(err), opts(root)),
  );
  assert.equal(rows(root)[0].failReason, "ENOENT");
});

test("untilExit waits for the exit code; exit 1 = fail, exit 2 = other, once only", () => {
  for (const [code, outcome] of [
    [1, "fail"],
    [2, "other"],
    [0, "ok"],
  ]) {
    const root = makeTempDir("pd-pe-");
    const o = opts(root, { untilExit: true });
    withPipelineEvent("export-android", () => {}, o);
    assert.equal(rows(root).length, 0, "nothing until the process exits");
    o.proc.emit("exit", code);
    o.proc.emit("exit", code);
    const all = rows(root);
    assert.equal(all.length, 1);
    assert.equal(all[0].outcome, outcome);
    if (code) assert.equal(all[0].failReason, `exit:${code}`);
  }
});

test("process.exitCode set by the run decides a settled run's outcome", () => {
  const root = makeTempDir("pd-pe-");
  const o = opts(root);
  withPipelineEvent(
    "export-smoke",
    () => {
      o.proc.exitCode = 1;
    },
    o,
  );
  assert.equal(rows(root)[0].outcome, "fail");
});

test("HARNESS_TELEMETRY off writes nothing (tool-run is not a mandatory kind)", () => {
  const root = makeTempDir("pd-pe-");
  withPipelineEvent("export-ios", () => {}, opts(root, { env: { HARNESS_TELEMETRY: "0" } }));
  assert.deepEqual(rows(root), []);
});

test("an unknown via or outcome is coerced to other, never stored raw", () => {
  const root = makeTempDir("pd-pe-");
  recordToolRun({ via: "shell", name: "n", outcome: "success" }, { root, env: {} });
  const [r] = rows(root);
  assert.equal(r.via, "other");
  assert.equal(r.outcome, "other");
});

test("helpers: exit mapping and reasons are codes, never messages", () => {
  assert.deepEqual(outcomeOfExit(0), { outcome: "ok" });
  assert.deepEqual(outcomeOfExit(undefined), { outcome: "ok" });
  assert.deepEqual(outcomeOfExit(1), { outcome: "fail", failReason: "exit:1" });
  assert.equal(reasonOfError(new TypeError("a b c")), "TypeError");
  assert.equal(reasonOfError({ code: "has spaces in it" }), "Object");
  assert.equal(reasonOfError("string"), "String");
});

test("a real process.exit(1) deep inside the run writes the row before the process ends", () => {
  const root = makeTempDir("pd-pe-");
  const script = join(root, "fixture.mjs");
  const mod = pathToFileURL(join(SCRIPTS, "lib", "pipeline-event.mjs")).href;
  writeFileSync(
    script,
    `import { withPipelineEvent } from ${JSON.stringify(mod)};
const deep = () => { setTimeout(() => process.exit(1), 5); };
withPipelineEvent("export-android", deep, { root: ${JSON.stringify(root)}, env: {}, untilExit: true });
`,
  );
  const r = spawnSync(process.execPath, [script], {
    windowsHide: true,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.equal(r.status, 1, r.stderr);
  const [row, ...more] = rows(root);
  assert.equal(more.length, 0);
  assert.equal(row.outcome, "fail");
  assert.equal(row.failReason, "exit:1");
});

// The static inventory: every pipeline the plan names imports the wrapper (plan Wave 2.1).
const PIPELINES = [
  "jen-video-to-frames",
  "export-android",
  "export-ios",
  "export-smoke",
  "export-windows",
  "store-deploy",
  "run-web-smoke",
  "run-web-capture",
  "blender-sprites",
  "sprite-studio-generate-run", // the Sprite Studio job runner (driveTakes)
];
test("INVENTORY: every listed pipeline entrypoint imports lib/pipeline-event.mjs", () => {
  const missing = PIPELINES.filter((n) => {
    const src = readFileSync(join(SCRIPTS, `${n}.mjs`), "utf8");
    return !/from\s+["']\.\/lib\/pipeline-event\.mjs["']/.test(src);
  });
  assert.deepEqual(missing, []);
});
