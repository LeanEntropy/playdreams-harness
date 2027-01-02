import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runInstalledPostSteps } from "../post-update.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { localOnly, stepExit, TRIAL_ENV } from "./update-step-exit.mjs";

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const TRIAL = { [TRIAL_ENV]: "1" };

test("a failed step exits 1 only while an update tries its steps on a copy", () => {
  assert.equal(stepExit(true, TRIAL), 1);
  assert.equal(stepExit(false, TRIAL), 0);
  assert.equal(stepExit(true, {}), 0);
  assert.equal(localOnly({}), false);
});

test("the trial reports a failed step", async () => {
  const root = makeTempDir("step-exit-");
  put(root, ".playdreams/harness-version.json", '{"version":"2.0.0","commit":"c2"}');
  const run = (_cmd, args) => {
    if (args[0].endsWith("mcp-build.mjs")) throw new Error("no");
  };
  const res = await runInstalledPostSteps({ root, run, warn: () => {} });
  assert.equal(res.ok, false);
  assert.deepEqual(res.failed, [".playdreams/scripts/mcp-build.mjs"]);
});
