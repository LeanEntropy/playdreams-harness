import assert from "node:assert/strict";
import { test } from "node:test";
import { AREAS, areaOf, isNeverMember } from "./capability-areas.mjs";

test("AREAS is the section 5 enum, in order, frozen", () => {
  assert.deepEqual(
    [...AREAS],
    ["art-studio", "sprites", "export", "hooks", "companion", "mcp", "gates", "other"],
  );
  assert.ok(Object.isFrozen(AREAS));
});

const P = (s) => `.playdreams/${s}`;

test("every row of the area table maps to its area", () => {
  const rows = [
    ["sprites", "scripts/sprite-studio.mjs"],
    ["sprites", "scripts/sprite-studio-api.mjs"],
    ["sprites", "scripts/sprite-studio-assets/picker-view.js"],
    ["sprites", "scripts/sprite-studio-assets/deep/x.css"],
    ["sprites", "scripts/jen-frames-cut.mjs"],
    ["sprites", "scripts/jen-video-to-frames.mjs"],
    ["art-studio", "scripts/art-gen.mjs"],
    ["art-studio", "scripts/studio-server.mjs"],
    ["art-studio", "scripts/jen-fetch-web.mjs"],
    ["art-studio", "scripts/playdreams-mcp/actions-art.mjs"],
    ["art-studio", "scripts/playdreams-mcp/actions-studio-nav.mjs"],
    ["export", "scripts/export-android.mjs"],
    ["export", "scripts/store-deploy.mjs"],
    ["export", "scripts/verify-manifest.mjs"],
    ["export", "scripts/audit-package.mjs"],
    ["export", "scripts/local-launch-smoke.mjs"],
    ["export", "scripts/marketing-shots.mjs"],
    ["gates", "hooks/game-containment-gate.mjs"],
    ["gates", "scripts/verdict.mjs"],
    ["gates", "scripts/verify-feature.mjs"],
    ["gates", "scripts/run-smoke.mjs"],
    ["gates", "scripts/run-capture.mjs"],
    ["gates", "scripts/run-perf.mjs"],
    ["hooks", "hooks/session-dispatch.mjs"],
    ["hooks", "hooks/lib/x.mjs"],
    ["companion", "scripts/companion-build.mjs"],
    ["companion", "scripts/build-companion.mjs"],
    ["mcp", "scripts/mcp-build.mjs"],
    ["mcp", "scripts/playdreams-mcp/server.mjs"],
    ["mcp", "scripts/playdreams-mcp/lib/tool.mjs"],
    ["mcp", "mcp-base.json"],
    ["mcp", "mcp-user.json"],
    ["mcp", "engines/godot/mcp.json"],
    ["other", "scripts/lib/telemetry.mjs"],
    ["other", "scripts/model-router.mjs"],
    ["other", "agent-extensions/_telemetry.md"],
    ["other", "engines/godot/agent-extensions/_gut-testing.md"],
  ];
  for (const [area, rel] of rows) assert.equal(areaOf(P(rel)), area, rel);
  assert.equal(areaOf(".playdreams/commands/game-status.md"), "other");
  assert.equal(areaOf("tools/project-assets.js"), "other");
});

test("first match wins", () => {
  // jen-frames-* is sprites although jen-* is art-studio; *-gate in hooks is gates before hooks.
  assert.equal(areaOf(P("scripts/jen-frames-x.mjs")), "sprites");
  assert.equal(areaOf(P("hooks/verify-feature-gate.mjs")), "gates");
  // verify-manifest* is export before gates' verify-*.
  assert.equal(areaOf(P("scripts/verify-manifest-x.mjs")), "export");
  // art-* beats *-companion*.
  assert.equal(areaOf(P("scripts/art-companion.mjs")), "art-studio");
  assert.equal(areaOf(P("scripts/jen-companion.mjs")), "art-studio");
});

test("a single * stays inside one path segment; backslashes normalize", () => {
  assert.equal(areaOf(P("scripts/art-x/deep.mjs")), "other");
  assert.equal(areaOf(".playdreams\\scripts\\art-gen.mjs"), "art-studio");
  assert.equal(areaOf("scripts/art-gen.mjs"), "other", "no .playdreams root");
});

test("never members: seeds, generated index, sidecars, junk", () => {
  for (const rel of [
    ".playdreams/commands/new-game.md",
    ".playdreams/agent-extensions/scripts-index.md",
    ".playdreams/agent-extensions/scripts-index.json",
    ".playdreams/scripts/art-gen.mjs.harness-new",
    ".playdreams/scripts/art-gen.mjs.bak",
    ".playdreams/scripts/art-gen.mjs.orig",
    ".playdreams/scripts/art-gen.mjs.rej",
    ".playdreams/scripts/art-gen.mjs~",
    ".playdreams/scripts/node_modules/x/index.js",
    ".playdreams/skills/x/__pycache__/a.pyc",
    ".playdreams/hooks/.DS_Store",
    ".playdreams\\scripts\\node_modules\\y.js",
  ])
    assert.equal(isNeverMember(rel), true, rel);
  for (const rel of [
    ".playdreams/scripts/art-gen.mjs",
    ".playdreams/scripts/backup.mjs",
    ".playdreams/scripts/model-router.mjs", // a normal harness file: its model choice is a setting
    ".playdreams/commands/game-status.md",
  ])
    assert.equal(isNeverMember(rel), false, rel);
});
