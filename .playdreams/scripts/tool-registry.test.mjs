// The registry is the code half of tool currency: every tool has a known class, a parser, steps and
// an official URL; no recipe launches npx or npm view; usage follows engine and targets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLASSES, guidedSteps, projectUses, TOOL_IDS, TOOLS, toolById } from "./tool-registry.mjs";
import { cliSurface } from "./lib/tool-tree.mjs";
import { parseVersion } from "./tool-versions.mjs";

const SAMPLE = { semver: "1.2.3", godot: "4.7.2.stable", unity: "6000.0.41f1", dotted: "34.0.0" };

test("every tool: known class, working parser, steps and an https URL", () => {
  for (const [id, t] of Object.entries(TOOLS)) {
    assert.ok(CLASSES.includes(t.class), `${id}: ${t.class}`);
    assert.ok(parseVersion(t.parser, SAMPLE[t.parser]), `${id}: parser ${t.parser}`);
    assert.ok(["stable", "major", "major-minor", "stream"].includes(t.track), `${id}: track`);
    assert.ok(t.steps.length > 0, `${id}: steps`);
    assert.match(t.url, /^https:\/\//, `${id}: url`);
  }
  for (const c of CLASSES)
    assert.ok(
      Object.values(TOOLS).some((t) => t.class === c),
      `class ${c} used`,
    );
});

test("no recipe uses npx or npm view (Arborist walks into a parent pnpm monorepo)", () => {
  const text = JSON.stringify(TOOLS);
  assert.doesNotMatch(text, /\bnpx\b/);
  assert.doesNotMatch(text, /npm view/);
});

test("internal deps are hidden; latest sources are npm, openupm, GitHub releases or release tarballs", () => {
  for (const id of ["web-tree-sitter"]) assert.equal(TOOLS[id].hidden, true);
  for (const t of Object.values(TOOLS))
    if (t.latest)
      assert.ok(["npm", "openupm", "github-releases", "github-release"].includes(t.latest.source));
  assert.deepEqual(TOOLS.context7.surface.mcpTools, ["resolve-library-id", "query-docs"]);
  assert.ok(TOOLS.codex.surface.cliFlags.includes("--model"));
});

test("projectUses: engines and targets; an unknown engine uses no engine tool", () => {
  assert.equal(projectUses(TOOLS.gopeak, { engine: "godot" }), true);
  assert.equal(projectUses(TOOLS.gopeak, { engine: "unity" }), false);
  assert.equal(projectUses(TOOLS.gopeak, { engine: null }), false);
  assert.equal(projectUses(TOOLS.context7, { engine: null }), true);
  assert.equal(projectUses(TOOLS.jdk, { targets: ["android"] }), true);
  assert.equal(projectUses(TOOLS.jdk, { targets: null }), false);
  assert.equal(projectUses(TOOLS.fastlane, { targets: ["ios"] }), true);
});

test("guidedSteps fills the exact version; toolById ignores prototype keys", () => {
  assert.match(
    guidedSteps(TOOLS.context7, { version: "4.4.4" })[0],
    /@upstash\/context7-mcp@4\.4\.4 --save-exact/,
  );
  assert.match(
    guidedSteps(TOOLS.vite, { version: "8.3.6", where: "prototypes/a" })[1],
    /In prototypes\/a, run: npm install vite@8\.3\.6/,
  );
  assert.equal(toolById("__proto__"), null);
  assert.equal(toolById("constructor"), null);
  assert.ok(TOOL_IDS.includes("unity-mcp-cli"));
});

test("unity-mcp-cli 2.x passes the CLI surface: --version prints, --help need not name it", () => {
  // unity-mcp-cli 2.0.1 (live, 2026-12-02): `--version` prints 2.0.1; --help lists run-tool,
  // wait-for-ready and status under "More commands" but never the --version flag.
  const help =
    "Unity-MCP CLI v2.0.1\nMore commands: bootstrap-local close run-tool run-system-tool status wait-for-ready";
  const run = (_node, args) => ({ stdout: args.includes("--version") ? "2.0.1\n" : help });
  const t = toolById("unity-mcp-cli");
  assert.deepEqual(cliSurface("cli.js", t, "2.0.1", { run }), { ok: true });
  const dropped = (_n, args) => ({
    stdout: args.includes("--version") ? "2.0.1\n" : help.replace(" wait-for-ready", ""),
  });
  assert.equal(cliSurface("cli.js", t, "2.0.1", { run: dropped }).failedCheck, "cli:surface");
});
