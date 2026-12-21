import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { hashContent, SEED_HASHES_PATH } from "./install-into.mjs";
import { signFakeSource } from "./lib/update-release-testkit.mjs";
import { buildMcpConfig } from "./mcp-build.mjs";
import { runUpdate } from "./update-harness.mjs";

// Field case: a customized mcp-base.json was preserved with a .harness-new sidecar, and the updater
// composed the OLD base (pd-gdk, asset-bank, templates) with the NEW engine fragment into an unusable
// .mcp.json.harness-new. buildMcpConfig must refuse to compose while a fragment it reads is pending.

const ROOT = "/proj";
const BASE = ".playdreams/mcp-base.json";
const FRAG = ".playdreams/engines/godot/mcp.json";
const OLD_BASE = {
  mcpServers: {
    "pd-gdk": { url: "old" },
    templates: { url: "old" },
    context7: { command: "node" },
  },
};
const NEW_BASE = { mcpServers: { "pd-design-knowledge": { url: "new" } } };
const NEW_FRAG = { mcpServers: { "pd-godot-engineering": { command: "node" } } };

function exactFs(files) {
  const store = new Map(Object.entries(files));
  return {
    existsSync: (p) => store.has(p),
    readFileSync: (p) => {
      if (!store.has(p)) throw new Error(`ENOENT ${p}`);
      return store.get(p);
    },
  };
}

const at = (rel) => join(ROOT, rel);
const project = (extra = {}) => ({
  [at(".playdreams/config.json")]: JSON.stringify({ engine: "godot" }),
  [at(BASE)]: JSON.stringify(OLD_BASE),
  [at(FRAG)]: JSON.stringify(NEW_FRAG),
  ...extra,
});

test("buildMcpConfig: composes when no fragment has a sidecar, never a pd-* or old name", () => {
  const out = buildMcpConfig({ fsLike: exactFs(project()), root: ROOT });
  assert.deepEqual(Object.keys(out.mcpServers), ["context7"]);
});

test("buildMcpConfig: a pending mcp-base.json sidecar throws MCP_FRAGMENT_PENDING naming it", () => {
  const fsLike = exactFs(project({ [at(`${BASE}.harness-new`)]: JSON.stringify(NEW_BASE) }));
  assert.throws(
    () => buildMcpConfig({ fsLike, root: ROOT }),
    (e) =>
      e.code === "MCP_FRAGMENT_PENDING" &&
      e.message.includes(".playdreams/mcp-base.json.harness-new") &&
      e.message.includes("resolve-sidecars.mjs") &&
      e.message.includes("node .playdreams/scripts/mcp-build.mjs"),
  );
});

test("buildMcpConfig: a pending engine-fragment sidecar throws MCP_FRAGMENT_PENDING naming it", () => {
  const fsLike = exactFs(project({ [at(`${FRAG}.harness-new`)]: "{}" }));
  assert.throws(
    () => buildMcpConfig({ fsLike, root: ROOT }),
    (e) =>
      e.code === "MCP_FRAGMENT_PENDING" &&
      e.message.includes(".playdreams/engines/godot/mcp.json.harness-new") &&
      !e.message.includes("mcp-base.json.harness-new"),
  );
});

test("buildMcpConfig: both pending → both named", () => {
  const fsLike = exactFs(
    project({ [at(`${BASE}.harness-new`)]: "{}", [at(`${FRAG}.harness-new`)]: "{}" }),
  );
  assert.throws(
    () => buildMcpConfig({ fsLike, root: ROOT }),
    (e) =>
      e.code === "MCP_FRAGMENT_PENDING" &&
      e.message.includes("mcp-base.json.harness-new") &&
      e.message.includes("engines/godot/mcp.json.harness-new"),
  );
});

// --- runUpdate: a customized mcp-base.json was preserved with a sidecar (install's step), the engine
// fragment is already the NEW one; step 6 must NOT compose a stale-mix .mcp.json.harness-new.
// Fixture mirrors update-harness.test.mjs.
function fakeProject() {
  const managed = { files: ["CLAUDE.md"], directories: [] };
  const files = {
    "proj/.playdreams/template-manifest.json": JSON.stringify({ templateVersion: "1.40", managed }),
    "proj/.playdreams/config.json": JSON.stringify({ engine: "godot" }),
    "proj/.playdreams/harness-version.json": JSON.stringify({
      version: "1.40",
      commit: "oldcommit",
      source: "SRC",
    }),
    "proj/CLAUDE.md": "v1",
    [`proj/${BASE}`]: JSON.stringify(OLD_BASE), // customized, preserved
    [`proj/${BASE}.harness-new`]: JSON.stringify(NEW_BASE), // its pending sidecar
    [`proj/${FRAG}`]: JSON.stringify(NEW_FRAG),
    "proj/.mcp.json": JSON.stringify(OLD_BASE),
    "SRC/.playdreams/template-manifest.json": JSON.stringify({ templateVersion: "1.49", managed }),
    [SEED_HASHES_PATH.replace(".playdreams", "SRC/.playdreams")]: JSON.stringify({
      "CLAUDE.md": [hashContent("v1")],
    }),
    "SRC/CLAUDE.md": "v1",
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
  const gitRunner = (args) => {
    if (args[0] === "status") return "";
    if (args[0] === "rev-parse") return "newcommit";
    return "";
  };
  return { fsLike, gitRunner };
}

test("runUpdate: a pending mcp-base.json sidecar → NO .mcp.json.harness-new is written", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const res = await runUpdate({ cwd: "proj", fsLike, gitRunner, sourceFlag: "SRC", log: () => {} });
  assert.equal(res.ok, true);
  assert.equal(
    "proj/.mcp.json.harness-new" in fsLike._f,
    false,
    "no stale-mix .mcp.json sidecar composed from the old base + new fragment",
  );
  assert.ok(!res.sidecars.includes(".mcp.json.harness-new"));
});
