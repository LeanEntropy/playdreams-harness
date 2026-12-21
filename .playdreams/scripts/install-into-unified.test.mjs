// Fresh installs start on the ONE local `playdreams` MCP server (v1.188.1): the shipped config.json
// records `mcp.unified: true`. The installer never rewrites an existing project's config: the update
// migration flips it only after its probe passes. A composed .mcp.json is always the unified layout:
// the old pd-* rollback is retired.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { install } from "./install-into.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL_CLI = join(REPO_ROOT, ".playdreams", "scripts", "install-into.mjs");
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
const cli = (target, engine) =>
  execFileSync(process.execPath, [INSTALL_CLI, target, "--engine", engine, "--no-tools"], {
    windowsHide: true,
    encoding: "utf8",
    stdio: "pipe",
    env: spawnEnvForTests(),
  });

for (const engine of ["godot", "unity", "web"]) {
  test(`CLI: a fresh --engine ${engine} install composes playdreams and none of the pd- servers`, () => {
    const target = makeTempDir(`unified-${engine}-`);
    cli(target, engine);
    assert.equal(readJson(target, ".playdreams/config.json").mcp?.unified, true);
    const names = servers(target);
    assert.ok(names.includes("playdreams"), names.join(", "));
    for (const pd of PD) assert.ok(!names.includes(pd), `${pd} composed: ${names.join(", ")}`);
    // The seeded .mcp.json is recomposed for the recorded engine (unity drops Godot's gopeak).
    if (engine !== "godot") assert.ok(!names.includes("gopeak"), names.join(", "));
  });
}

test("CLI: a fresh install's generated agents reference mcp__playdreams__ tools", () => {
  const target = makeTempDir("unified-agents-");
  cli(target, "godot");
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
  install({ sourceRoot: REPO_ROOT, targetRoot: target, engine: "godot", gitTracked: () => [] });
  assert.deepEqual(readJson(target, ".playdreams/config.json"), cfg);
  assert.deepEqual(readJson(target, ".mcp.json"), mcp);
  assert.ok(!existsSync(join(target, ".playdreams", "config.json.harness-new")));
});

test("CLI: an existing godot project on a forward 4.8 keeps 4.8 after install-into --engine godot", () => {
  const target = makeTempDir("unified-forward-");
  putJson(target, ".playdreams/config.json", { engine: "godot", engineVersions: { godot: "4.8" } });
  cli(target, "godot");
  assert.equal(readJson(target, ".playdreams/config.json").engineVersions.godot, "4.8");
});

test("a recorded mcp.unified: false no longer composes the legacy layout on a track", () => {
  const target = makeTempDir("unified-rollback-");
  putJson(target, ".playdreams/config.json", { engine: "web", mcp: { unified: false } });
  install({ sourceRoot: REPO_ROOT, targetRoot: target, engine: "web", gitTracked: () => [] });
  assert.equal(readJson(target, ".playdreams/config.json").mcp.unified, false, "config untouched");
  const names = servers(target);
  assert.ok(names.includes("playdreams"), names.join(", "));
  assert.deepEqual(
    names.filter((n) => n.startsWith("pd-")),
    [],
  );
});
