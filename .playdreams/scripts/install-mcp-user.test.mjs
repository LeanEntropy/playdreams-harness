// A server the user added straight into the harness-owned mcp-base.json conflicted on every update
// (upstream appends there too). install() now moves a PURE user addition — proven against the
// recorded merge base — into .playdreams/mcp-user.json and takes upstream's mcp-base.json, and
// mcp-build composes the user file last, so the server stays in .mcp.json with no sidecar.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent, install } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { buildMcpConfig } from "./mcp-build.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const BASE_REL = ".playdreams/mcp-base.json";
const USER_REL = ".playdreams/mcp-user.json";
const j = (v) => `${JSON.stringify(v, null, 2)}\n`;
const A = { type: "stdio", command: "node", args: ["a.mjs"] };
const V1 = j({ mcpServers: { a: A } });
const V2 = j({
  mcpServers: { a: A, playdreams: { type: "stdio", command: "node", args: ["p.mjs"] } },
});
const MINE = { type: "stdio", command: "my-tool" };

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (root, rel) => readFileSync(join(root, rel), "utf8");

function source(root, baseText) {
  put(root, BASE_REL, baseText);
  put(
    root,
    ".playdreams/template-manifest.json",
    j({
      templateVersion: "9.9.9",
      managed: { files: [BASE_REL, ".playdreams/template-manifest.json"] },
    }),
  );
  put(root, ".playdreams/stock-hashes.json", j({ [BASE_REL]: [hashContent(V1), hashContent(V2)] }));
  put(root, ".playdreams/seed-hashes.json", j({}));
}
const run = (src, tgt) =>
  install({ sourceRoot: src, targetRoot: tgt, engine: "godot", gitTracked: () => [] });

test("a pure user addition in mcp-base.json moves to mcp-user.json; upstream base taken, no sidecar", () => {
  const s1 = makeTempDir("mcpu-s1-");
  const s2 = makeTempDir("mcpu-s2-");
  const tgt = makeTempDir("mcpu-t-");
  try {
    source(s1, V1);
    source(s2, V2);
    put(tgt, ".playdreams/config.json", j({ engine: "godot" }));
    run(s1, tgt);
    assert.equal(read(tgt, BASE_REL), V1, "first install recorded the base");
    put(tgt, BASE_REL, j({ mcpServers: { a: A, "my-user-tool": MINE } }));
    const report = run(s2, tgt);
    assert.equal(read(tgt, BASE_REL), V2, "upstream mcp-base.json taken");
    assert.equal(existsSync(join(tgt, `${BASE_REL}.harness-new`)), false, "no sidecar");
    assert.deepEqual(JSON.parse(read(tgt, USER_REL)), { mcpServers: { "my-user-tool": MINE } });
    assert.deepEqual(report.mcpUserMoved, [{ file: BASE_REL, servers: ["my-user-tool"] }]);
    put(tgt, ".playdreams/engines/godot/mcp.json", j({ mcpServers: {} }));
    const composed = buildMcpConfig({ root: tgt });
    assert.deepEqual(Object.keys(composed.mcpServers).sort(), ["a", "my-user-tool", "playdreams"]);
  } finally {
    for (const d of [s1, s2, tgt]) rmSync(d, { recursive: true, force: true });
  }
});

test("an edited harness server is NOT moved: the normal sidecar path still protects it", () => {
  const s1 = makeTempDir("mcpu-s1-");
  const s2 = makeTempDir("mcpu-s2-");
  const tgt = makeTempDir("mcpu-t-");
  try {
    source(s1, V1);
    source(s2, j({ mcpServers: { a: { ...A, args: ["a2.mjs"] } } }));
    put(tgt, ".playdreams/config.json", j({ engine: "godot" }));
    run(s1, tgt);
    const ours = j({ mcpServers: { a: { ...A, env: { X: "1" } }, "my-user-tool": MINE } });
    put(tgt, BASE_REL, ours);
    const report = run(s2, tgt);
    assert.equal(existsSync(join(tgt, USER_REL)), false);
    assert.deepEqual(report.mcpUserMoved ?? [], []);
    assert.notEqual(read(tgt, BASE_REL), j({ mcpServers: { a: { ...A, args: ["a2.mjs"] } } }));
  } finally {
    for (const d of [s1, s2, tgt]) rmSync(d, { recursive: true, force: true });
  }
});

test("mcp-build composes mcp-user.json last (user entry wins a same-name clash)", () => {
  const root = makeTempDir("mcpu-build-");
  try {
    put(root, ".playdreams/config.json", j({ engine: "godot" }));
    put(root, BASE_REL, V2);
    put(root, ".playdreams/engines/godot/mcp.json", j({ mcpServers: {} }));
    put(root, USER_REL, j({ mcpServers: { mine: MINE, a: MINE } }));
    const c = buildMcpConfig({ root });
    assert.deepEqual(c.mcpServers.mine, MINE);
    assert.deepEqual(c.mcpServers.a, MINE);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
