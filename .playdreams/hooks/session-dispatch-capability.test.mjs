// SessionStart and the [capability] status line (capability-reporting plan, Task 8).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gameProject, project, tmpParent } from "../scripts/capability-fixture.mjs";
import { readState, STATE_PATH, writeState } from "../scripts/lib/capability-state.mjs";
import { capabilityPart } from "./session-dispatch.mjs";

delete process.env.HARNESS_NOTICE_FORCE;
const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "session-dispatch.mjs");
const parents = [];
after(() => {
  for (const p of parents)
    nodeFs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const parent = () => {
  const p = tmpParent("ss");
  parents.push(p);
  return p;
};

function runDispatcher(root) {
  const env = { ...process.env, HARNESS_PROJECT_DIR: root, HARNESS_ENGINE_AUTORECONCILE: "false" };
  delete env.HARNESS_TELEMETRY_AUTOSEND;
  env.HARNESS_TELEMETRY = "on";
  // NODE_TEST_CONTEXT (inherited) keeps flushTelemetry from starting a real background sync.
  return spawnSync(process.execPath, [DISPATCHER], {
    windowsHide: true,
    cwd: root,
    input: "{}",
    encoding: "utf8",
    env,
  });
}

test("SessionStart prints the [capability] line with a pending set, nothing without one", () => {
  const pending = project(parent());
  const r = runDispatcher(pending);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\[capability\] 1 harness change set\(s\) here may help every project/m);
  assert.match(r.stdout, /capability-report\.mjs show/);
  const none = gameProject(parent());
  const r2 = runDispatcher(none);
  assert.equal(r2.status, 0, r2.stderr);
  assert.doesNotMatch(r2.stdout, /\[capability\]/);
});

const ON = { HARNESS_TELEMETRY: "on" };
const once = async (root) => {
  const a = performance.now();
  await capabilityPart(root, { env: ON });
  return performance.now() - a;
};
/**
 * The fastest of 20 runs per project, the two projects INTERLEAVED: a loaded full suite stalls
 * whichever block of runs it lands on (8.17 vs 1.56 ms medians, measured back to back mid-suite),
 * while interleaving spreads the load over both sides and the fastest run drops the stalls. A
 * regression that reads the big state costs every run, the fastest included.
 */
async function fastestPair(a, b) {
  const ta = [];
  const tb = [];
  for (let i = 0; i < 20; i++) {
    ta.push(await once(a));
    tb.push(await once(b));
  }
  return [Math.min(...ta), Math.min(...tb)];
}

test("SessionStart cost with a 1 MB state file stays within 5 ms of the run without it", async () => {
  const big = project(parent());
  const state = readState(big);
  const filler = {};
  for (let i = 0; i < 40_000; i++) filler[`${(i * 2654435761) % 4294967296}`.padStart(10, "0")] = i;
  state.sets["art-studio"].baseline = {
    kind: "not-shareable",
    members: [],
    lineHashes: { x: filler },
  };
  state.sets["art-studio"].decision = "pending";
  writeState(big, state);
  const bytes = nodeFs.statSync(join(big, STATE_PATH)).size;
  assert.ok(bytes >= 1_000_000, `state is ${bytes} bytes`);
  const empty = gameProject(parent());
  await fastestPair(big, empty); // warm the module import
  const [withState, without] = await fastestPair(big, empty);
  assert.ok(
    withState - without < 5,
    `with ${withState.toFixed(2)} ms, without ${without.toFixed(2)} ms`,
  );
  assert.match(await capabilityPart(big, { env: ON }), /^\[capability\] /);
  // The deterministic half: the banner never opens the 1 MB state, only its small summary.
  const opened = [];
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, ...rest) => {
      opened.push(String(p).replaceAll("\\", "/"));
      return nodeFs.readFileSync(p, ...rest);
    },
  };
  assert.match(await capabilityPart(big, { env: ON, fsLike }), /^\[capability\] /);
  assert.ok(opened.length > 0, "the banner read nothing: the recorder is not wired");
  assert.deepEqual(
    opened.filter((p) => p.endsWith(STATE_PATH)),
    [],
    `the banner read the state file: ${opened.join(", ")}`,
  );
});
