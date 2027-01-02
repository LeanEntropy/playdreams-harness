// While an MCP fragment (mcp-base.json / engine mcp.json) has a .harness-new sidecar, buildMcpConfig
// refuses to compose .mcp.json. The updater used to swallow that refusal silently, so the user got
// no new servers and no word about it. The summary must say .mcp.json was not recomposed, and what
// to run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { signFakeSource } from "./lib/update-release-testkit.mjs";
import { MCP_FRAGMENT_PENDING, pendingFragmentLine } from "./mcp-build.mjs";
import { runUpdate } from "./update-harness.mjs";

function fakeProject() {
  const files = {
    "proj/.playdreams/template-manifest.json": JSON.stringify({
      templateVersion: "1.40",
      managed: { files: [], directories: [] },
    }),
    "proj/.playdreams/config.json": JSON.stringify({ engine: "godot" }),
    "proj/.playdreams/harness-version.json": JSON.stringify({
      version: "1.40",
      commit: "oldcommit",
      source: "SRC",
    }),
    "proj/.mcp.json": '{"mcpServers":{"x":1}}',
    "SRC/.playdreams/template-manifest.json": JSON.stringify({
      templateVersion: "1.49",
      managed: { files: [], directories: [] },
    }),
  };
  signFakeSource(files);
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  const fsLike = {
    _f: files,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error(`ENOENT ${k}`);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [],
  };
  const gitRunner = (args) => (args[0] === "rev-parse" ? "newcommit" : "");
  return { fsLike, gitRunner };
}

const emptyReport = () => ({
  copied: [],
  unchanged: [],
  skipped: [],
  refreshed: [],
  current: [],
  customized: [],
  declined: [],
  declinedIgnored: [],
  staleRootSeeds: [],
  excluded: 0,
  gitignoreMerged: false,
  removed: [],
});

const PENDING = [".playdreams/mcp-base.json.harness-new"];

function installerWith(buildMcpConfig) {
  return async (url) => {
    if (url.includes("mcp-build.mjs")) return { buildMcpConfig };
    return { install: () => emptyReport(), pruneObsoleteTemplates: () => ({ pruned: [] }) };
  };
}

async function update(buildMcpConfig) {
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    importFn: installerWith(buildMcpConfig),
  });
  return { res, logs, fsLike };
}

test("runUpdate: a pending MCP fragment sidecar is reported — the config NOT recomposed, and what to run", async () => {
  const { res, logs, fsLike } = await update(() => {
    const err = new Error(pendingFragmentLine(PENDING));
    err.code = MCP_FRAGMENT_PENDING;
    err.pending = PENDING;
    throw err;
  });
  assert.equal(res.ok, true);
  assert.equal(fsLike._f["proj/.mcp.json"], '{"mcpServers":{"x":1}}', ".mcp.json untouched");
  const line = logs.find((l) => l.includes(".codex/config.toml was NOT recomposed"));
  assert.ok(line, `summary names the skipped recompose:\n${logs.join("\n")}`);
  assert.ok(line.includes(".playdreams/mcp-base.json.harness-new"), "names the pending sidecar");
  assert.ok(
    line.includes("resolve-sidecars.mjs") && line.includes("mcp-build.mjs"),
    "says what to run",
  );
});

test("runUpdate: any OTHER buildMcpConfig failure stays silent (no fragment yet) — unchanged", async () => {
  const { res, logs } = await update(() => {
    throw new Error("no MCP fragment for engine");
  });
  assert.equal(res.ok, true);
  assert.equal(
    logs.some((l) => l.includes("NOT recomposed")),
    false,
  );
});

test("runUpdate: a composable .mcp.json prints no pending line", async () => {
  const { logs } = await update(() => ({ mcpServers: { x: 1 } }));
  assert.equal(
    logs.some((l) => l.includes("NOT recomposed")),
    false,
  );
});

test("runUpdate: names user MCP servers install moved to .playdreams/mcp-user.json", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    importFn: async (url) => {
      if (url.includes("mcp-build.mjs"))
        return { buildMcpConfig: () => ({ mcpServers: { x: 1 } }) };
      return {
        install: () => ({
          ...emptyReport(),
          mcpUserMoved: [{ file: ".playdreams/mcp-base.json", servers: ["my-user-tool"] }],
        }),
        pruneObsoleteTemplates: () => ({ pruned: [] }),
      };
    },
  });
  const line = logs.find((l) => l.includes("mcp-user.json"));
  assert.ok(line, logs.join("\n"));
  assert.ok(line.includes("my-user-tool") && line.includes(".playdreams/mcp-base.json"), line);
});
