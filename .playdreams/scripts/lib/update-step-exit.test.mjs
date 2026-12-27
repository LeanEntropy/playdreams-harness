import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInstalledPostSteps } from "../post-update.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { localOnly, stepExit, TRIAL_ENV } from "./update-step-exit.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const migrate = (name, root, env) =>
  spawnSync(process.execPath, [join(SCRIPTS, "migrations", name), "--root", root], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, ...env },
  });
const TRIAL = { [TRIAL_ENV]: "1" };

test("a failed step exits 1 only while an update tries its steps on a copy", () => {
  assert.equal(stepExit(true, TRIAL), 1);
  assert.equal(stepExit(false, TRIAL), 0);
  assert.equal(stepExit(true, {}), 0);
  assert.equal(localOnly({}), false);
});

test("release-ledger: a broken ledger folder is a failure in the trial and a line otherwise", () => {
  const root = makeTempDir("step-exit-");
  put(root, ".playdreams/var/dani/publish-ledger.jsonl", "{}\n");
  put(root, ".playdreams/var/release", "a file where the folder must go");
  const trial = migrate("release-ledger.mjs", root, TRIAL);
  assert.equal(trial.status, 1, trial.stdout + trial.stderr);
  assert.match(trial.stdout, /not migrated/);
  assert.equal(migrate("release-ledger.mjs", root, {}).status, 0);
});

test("the trial runs no step that needs a network or a key, and reports a failed one", async () => {
  const root = makeTempDir("step-exit-");
  put(root, ".playdreams/harness-version.json", '{"version":"2.0.0","commit":"c2"}');
  const calls = [];
  const run = (_cmd, args) => {
    calls.push(args[0]);
    if (args[0].endsWith("release-ledger.mjs")) throw new Error("no");
  };
  const res = await runInstalledPostSteps({ root, run, warn: () => {}, localOnly: true });
  assert.equal(res.ok, false);
  assert.deepEqual(res.failed, [".playdreams/scripts/migrations/release-ledger.mjs"]);
  assert.ok(!calls.some((c) => /pd-gdk|playdreams-mcp/.test(c)));
  assert.ok(calls.some((c) => c.endsWith("migrate-layout.mjs")));
});

test("after publishing only the network steps run", async () => {
  const root = makeTempDir("step-exit-");
  put(root, ".playdreams/harness-version.json", '{"version":"2.0.0","commit":"c2"}');
  const calls = [];
  const run = (_cmd, args) => calls.push(args[0]);
  await runInstalledPostSteps({ root, run, networkOnly: true, force: true });
  assert.deepEqual(calls, [
    ".playdreams/scripts/migrations/pd-gdk.mjs",
    ".playdreams/scripts/migrations/playdreams-mcp.mjs",
  ]);
});
