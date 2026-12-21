// The unified layout is the only layout: the composed .mcp.json holds `playdreams` plus the
// third-party servers, whatever `mcp.unified` says (the old pd-* rollback is retired). The same
// composition writes the Codex project config.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { TOOL_RENAMED } from "./lib/mcp-renamed.mjs";
import { buildMcpConfig, composeMcp } from "./mcp-build.mjs";

const REPO_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PD = Object.keys(TOOL_RENAMED);

/** The real shipped base + fragments, with the project config replaced. */
const shippedFs = (config) => ({
  readFileSync: (p, enc) =>
    p.replaceAll("\\", "/").endsWith(".playdreams/config.json")
      ? JSON.stringify(config)
      : readFileSync(p, enc),
  existsSync,
});

for (const engine of ["godot", "unity", "web"]) {
  test(`${engine}: every mcp.unified value composes playdreams plus third-party entries only`, () => {
    const names = (mcp) =>
      Object.keys(
        buildMcpConfig({ fsLike: shippedFs({ engine, mcp }), root: REPO_ROOT }).mcpServers,
      ).sort();
    const unified = names({ unified: true });
    assert.ok(unified.includes("playdreams"), unified.join(","));
    assert.deepEqual(
      unified.filter((n) => n.startsWith("pd-")),
      [],
    );
    for (const mcp of [undefined, { unified: false }, {}])
      assert.deepEqual(names(mcp), unified, `mcp=${JSON.stringify(mcp)} composes the same layout`);
  });
}

test("the shipped base and fragments hold no pd-* server any more", () => {
  const read = (...p) => JSON.parse(readFileSync(nodePath.join(REPO_ROOT, ...p), "utf8"));
  const frags = ["godot", "unity", "web"].map((e) => read(".playdreams", "engines", e, "mcp.json"));
  for (const cfg of [read(".playdreams", "mcp-base.json"), ...frags]) {
    const names = [...Object.keys(cfg.mcpServers ?? {}), ...(cfg.base ?? [])];
    assert.deepEqual(
      names.filter((n) => PD.includes(n)),
      [],
    );
  }
});

test("composeMcp always drops the pd- servers the unified server replaces", () => {
  const base = { mcpServers: { "pd-asset-bank": {}, context7: {}, playdreams: {} } };
  const frag = { mcpServers: { "pd-godot-engineering": {}, gopeak: {} } };
  assert.deepEqual(Object.keys(composeMcp(base, frag).mcpServers), [
    "context7",
    "playdreams",
    "gopeak",
  ]);
});

test("installProfile art: only the playdreams server, no engine needed", () => {
  const fsLike = shippedFs({ installProfile: "art" });
  assert.deepEqual(Object.keys(buildMcpConfig({ fsLike, root: REPO_ROOT }).mcpServers), [
    "playdreams",
  ]);
  assert.throws(() => buildMcpConfig({ fsLike: shippedFs({}), root: REPO_ROOT }), /no `engine`/);
});
