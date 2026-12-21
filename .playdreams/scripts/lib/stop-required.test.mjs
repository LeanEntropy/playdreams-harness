// @policy-test
import assert from "node:assert/strict";
import fs, { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { markAsDevRepo } from "./dev-repo.fixtures.test.mjs";
import { stockSettingsFor } from "./engine-track.mjs";
import { stopRegistered, stopRequired } from "./stop-required.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function put(root, rel, value) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(value));
}

function project(engine = "godot") {
  const root = makeTempDir("stop-required-");
  put(root, ".playdreams/config.json", { engine });
  return root;
}

const settings = ".claude/settings.json";
const dispatcher = {
  type: "command",
  command: 'node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/stop-dispatch.mjs"',
};
const wired = { hooks: { Stop: [{ hooks: [dispatcher] }] } };

test("production Stop intent matches the stock settings shipped for Godot and Unity", () => {
  for (const engine of ["godot", "unity"]) {
    const root = project(engine);
    put(root, settings, stockSettingsFor(fs, HARNESS_ROOT, engine).stock);
    assert.equal(stopRegistered(root), true, engine);
    assert.equal(stopRequired(root), true, engine);
  }
});

test("removing the Godot dispatcher from live settings leaves Stop required", () => {
  const root = project();
  const other = { type: "command", command: "node .playdreams/hooks/studio-rewake.mjs" };
  put(root, settings, { hooks: { Stop: [{ hooks: [other] }], SubagentStop: wired.hooks.Stop } });
  assert.equal(stopRequired(root), true);
  assert.equal(stopRegistered(root), false);
});

test("absent or malformed settings cannot hide a missing production Stop", () => {
  const root = project();
  assert.equal(stopRegistered(root), false);
  assert.equal(stopRequired(root), true);
  put(root, settings, { hooks: { Stop: {} } });
  assert.equal(stopRegistered(root), false);
  writeFileSync(join(root, settings), "{");
  assert.equal(stopRegistered(root), false);
  assert.equal(stopRequired(root), true);
});

test("the web track follows its own stock settings even with stale production wiring", () => {
  const root = project("web");
  const dir = ".playdreams/engines/web";
  put(root, `${dir}/track.json`, { seeds: { [settings]: "settings.json" } });
  const { stock } = stockSettingsFor(fs, HARNESS_ROOT, "web");
  put(root, `${dir}/settings.json`, stock);
  put(root, settings, stock);
  assert.equal(stopRequired(root), false);
  assert.equal(stopRegistered(root), false);
  put(root, settings, wired);
  assert.equal(stopRequired(root), false);
  assert.equal(stopRegistered(root), true);
  put(root, `${dir}/settings.json`, wired);
  assert.equal(stopRequired(root), true, "a track that adds the dispatcher opts in");
});

test("the dev repo off-switch takes precedence over production wiring", () => {
  const root = project();
  markAsDevRepo(root);
  put(root, settings, wired);
  assert.equal(stopRequired(root), false);
  assert.equal(stopRegistered(root), true);
});
