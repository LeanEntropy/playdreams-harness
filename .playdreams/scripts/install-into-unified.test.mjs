// Fresh installs start on the ONE local `playdreams` MCP server (v1.188.1): the shipped config.json
// records `mcp.unified: true`. The installer never rewrites an existing project's config: the update
// migration flips it only after its probe passes. A composed .mcp.json is always the unified layout:
// the old pd-* rollback is retired.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { install } from "./install-into.mjs";
import { preparedProject, runInstall, sourceWithHistory } from "./lib/prepared-project-testkit.mjs";
import { fixedGitDir, makeTempDir } from "./lib/test-tmp.mjs";

process.env.GIT_DIR = fixedGitDir(); // the installer asks for this checkout's commit
const PD = [
  "pd-game-design-knowledge",
  "pd-asset-bank",
  "pd-code-templates",
  "pd-godot-engineering",
];

const readJson = (root, rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
const servers = (root) => Object.keys(readJson(root, ".mcp.json").mcpServers);
const putJson = (root, rel, v) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), `${JSON.stringify(v, null, 2)}\n`);
};
// A copy, with a Godot-only server in the .mcp.json that a new project is seeded with.
const SRC = sourceWithHistory({}, ".playdreams/hooks/session-dispatch.mjs");
const seeded = readJson(SRC, ".mcp.json");
seeded.mcpServers.gopeak = { command: "node", args: ["gopeak.mjs"] };
putJson(SRC, ".mcp.json", seeded);
// A copy of what the CLI installs into an empty folder.
const fresh = (engine) => preparedProject(SRC, "--engine", engine).copy(`unified-${engine}-`);

for (const engine of ["godot", "unity", "web"]) {
  test(`CLI: a fresh --engine ${engine} install composes playdreams and none of the pd- servers`, () => {
    const target = fresh(engine);
    assert.equal(readJson(target, ".playdreams/config.json").mcp?.unified, true);
    const names = servers(target);
    assert.ok(names.includes("playdreams"), names.join(", "));
    for (const pd of PD) assert.ok(!names.includes(pd), `${pd} composed: ${names.join(", ")}`);
    // The seeded .mcp.json is recomposed for the recorded engine (unity drops Godot's gopeak).
    if (engine !== "godot") assert.ok(!names.includes("gopeak"), names.join(", "));
  });
}

test("CLI: a fresh install's generated agents reference mcp__playdreams__ tools", () => {
  const target = fresh("godot");
  const civi = readFileSync(join(target, ".claude", "agents", "civi.md"), "utf8");
  assert.match(civi, /mcp__playdreams__gdk_/);
  assert.match(civi, /mcp__playdreams__godot_/);
});

test("an existing project with no recorded mcp key is not flipped", () => {
  const target = makeTempDir("unified-legacy-");
  const cfg = { engine: "godot", engineVersion: "4.7" };
  const mcp = { mcpServers: { "pd-game-design-knowledge": { type: "http", url: "https://x" } } };
  putJson(target, ".playdreams/config.json", cfg);
  putJson(target, ".mcp.json", mcp);
  install({ sourceRoot: SRC, targetRoot: target, engine: "godot", gitTracked: () => [] });
  assert.deepEqual(readJson(target, ".playdreams/config.json"), cfg);
  assert.deepEqual(readJson(target, ".mcp.json"), mcp);
  assert.ok(!existsSync(join(target, ".playdreams", "config.json.harness-new")));
});

test("CLI: an existing godot project on a forward 4.8 keeps 4.8 after install-into --engine godot", () => {
  const target = makeTempDir("unified-forward-");
  putJson(target, ".playdreams/config.json", { engine: "godot", engineVersions: { godot: "4.8" } });
  runInstall(SRC, target, "--engine", "godot");
  assert.equal(readJson(target, ".playdreams/config.json").engineVersions.godot, "4.8");
});

test("a recorded mcp.unified: false no longer composes the legacy layout on a track", () => {
  const target = makeTempDir("unified-rollback-");
  putJson(target, ".playdreams/config.json", { engine: "web", mcp: { unified: false } });
  install({ sourceRoot: SRC, targetRoot: target, engine: "web", gitTracked: () => [] });
  assert.equal(readJson(target, ".playdreams/config.json").mcp.unified, false, "config untouched");
  const names = servers(target);
  assert.ok(names.includes("playdreams"), names.join(", "));
  assert.deepEqual(
    names.filter((n) => n.startsWith("pd-")),
    [],
  );
});

test("CLI: the first session after a first install says nothing about an update", () => {
  const target = fresh("godot");
  assert.equal(readJson(target, ".playdreams/harness-version.json").previousVersion, null);
  // NODE_TEST_CONTEXT (kept): the background steps are not really started from a test.
  const out = execFileSync(
    process.execPath,
    [join(target, ".playdreams/hooks/session-dispatch.mjs")],
    {
      windowsHide: true,
      cwd: target,
      encoding: "utf8",
      input: JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: target }),
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: target,
        HARNESS_ENGINE_AUTORECONCILE: "false",
        HARNESS_TELEMETRY_AUTOSEND: "false",
      },
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  assert.notEqual(out.trim(), "", "the dispatcher ran");
  assert.doesNotMatch(out, /\[update\]|post-update steps|update not finished/i);
});
