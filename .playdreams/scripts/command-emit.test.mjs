// @policy-test
// `telemetry.mjs tool-run` is silent and always exits 0.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
test("telemetry.mjs tool-run is silent and exits 0, even on a bad or missing name", () => {
  const cli = join(ROOT, ".playdreams/scripts/telemetry.mjs");
  for (const args of [
    ["tool-run", "--via", "command", "--name", "game-status"],
    ["tool-run", "--via", "command", "--name", "rm -rf / && echo"],
    ["tool-run"],
  ]) {
    const r = spawnSync(process.execPath, [cli, ...args], { windowsHide: true, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "stdout is injected into the command prompt");
    assert.equal(r.stderr, "");
  }
});
