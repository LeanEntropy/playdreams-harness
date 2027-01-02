import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXTERNAL_DIR, resolveExternal } from "./lib/local-pkg.mjs";
import { RENAMED } from "./lib/mcp-renamed.mjs";
import { buildMcpConfig, composeMcp } from "./mcp-build.mjs";
import { TOOLS } from "./tool-registry.mjs";

const REPO_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
const readJson = (...rel) => JSON.parse(readFileSync(nodePath.join(REPO_ROOT, ...rel), "utf8"));

// NO stdio MCP server may launch via `npx`. npx resolves a project root by walking UP from the cwd,
// so a harness sitting inside a foreign monorepo (e.g. a pnpm workspace, as the dev box is) makes
// npm's Arborist read a node_modules it cannot parse and die with "Cannot read properties of null
// (reading 'package')". Every such server then dies SILENTLY — no tools appear, no error surfaced.
// The fix is uniform: launch every entry point with `node`. The PlayDreams tools (Godot included)
// come from the one in-repo `playdreams` server; the three third-party ones (context7,
// framelink-figma, gopeak) go straight to their own bin.

// A server needing user config (a PAT, an engine path) launches THROUGH the env shim, because an MCP
// client expands `${VAR}` only from a real OS env var and never from `.env` — where harness doctrine
// says all config lives. The shim reads `.env` and injects the var; without it FIGMA_API_KEY arrived
// empty (server hard-exits) and GODOT_PATH arrived empty (server boots, every Godot tool then fails).
const SHIM = ".playdreams/scripts/mcp-env-launch.mjs";

// The third-party servers live in the PROJECT-OWNED .playdreams/mcp-external tree and launch through
// the shim's --pkg, which resolves the package's own bin there (lib/local-pkg.mjs) and runs it with
// node — so no config names an entry file inside a node_modules any more.
// [server, source fragment, --pkg value, npm package, env mapping (or null), trailing server args]
const VENDORED = [
  [
    "context7",
    ["mcp-base.json"],
    "@upstash/context7-mcp:context7-mcp",
    "@upstash/context7-mcp",
    null,
    [],
  ],
  [
    "framelink-figma",
    ["mcp-base.json"],
    "figma-developer-mcp:figma-developer-mcp",
    "figma-developer-mcp",
    "FIGMA_API_KEY=FIGMA_PAT",
    ["--", "--stdio"],
  ],
  [
    "gopeak",
    ["engines", "godot", "editor-bridges", "gopeak.json"],
    "gopeak:gopeak",
    "gopeak",
    "GODOT_PATH=GODOT_BIN",
    [],
  ],
];

test("no bundled stdio server: the Godot tools ship in the playdreams server", () => {
  // The design knowledge is the hosted pd-game-design-knowledge, forwarded by playdreams.
  assert.ok(!("game-design-knowledge" in buildMcpConfig({ root: REPO_ROOT }).mcpServers));
  assert.deepEqual(readJson(".playdreams", "engines", "godot", "mcp.json"), { mcpServers: {} });
  const gge = [".playdreams", "mcp-servers", "godot-game-engineering"];
  assert.ok(!existsSync(nodePath.join(REPO_ROOT, ...gge, "server.ts")), "standalone server.ts");
  assert.ok(existsSync(nodePath.join(REPO_ROOT, ...gge, "dist", "dispatch.mjs")), "the bundle");
});

for (const [name, cfgRel, pkgArg, pkg, mapping, trailing] of VENDORED) {
  test(`third-party server "${name}" launches through mcp-env-launch --pkg (mcp-external), never npx`, () => {
    const srv = readJson(".playdreams", ...cfgRel).mcpServers[name];
    assert.ok(srv, `${name} declared in ${cfgRel.join("/")}`);
    assert.equal(srv.command, "node", "never npx (unusable in a foreign monorepo)");
    assert.match(srv.description ?? "", /tool-currency\.mjs install` once/i);
    const map = mapping ? ["--map", mapping] : [];
    assert.deepEqual(srv.args, [SHIM, "--pkg", pkgArg, ...map, ...trailing]);
  });

  test(`"${name}" declares no ${"$"}{VAR} placeholder in env (the client cannot expand it from .env)`, () => {
    // The contradiction this fixes: `${FIGMA_PAT}` in an env block resolves ONLY from a real OS env
    // var. Left there it would ALSO shadow the shim — an unexpanded literal is a non-empty value.
    const srv = readJson(".playdreams", ...cfgRel).mcpServers[name];
    for (const [k, v] of Object.entries(srv.env ?? {}))
      assert.ok(!/\$\{/.test(String(v)), `${name}.env.${k} still uses a ${"$"}{VAR} placeholder`);
  });

  test(`"${name}" is a registered mcp-external tool (installed by tool-currency, never pinned), not in mcp-servers`, () => {
    // The harness ships identities only: the tool is registered for the project-owned tree and
    // `tool-currency.mjs install` puts it there; the shipped package.json pins no version.
    assert.ok(
      Object.values(TOOLS).some((t) => t.pkg === pkg && t.tree === EXTERNAL_DIR),
      `${pkg} is not a registered ${EXTERNAL_DIR} tool ⇒ tool-currency.mjs install won't fetch it`,
    );
    assert.equal(readJson(EXTERNAL_DIR, "package.json").dependencies?.[pkg], undefined, "no pin");
    const ms = readJson(".playdreams", "mcp-servers", "package.json").dependencies ?? {};
    assert.equal(ms[pkg], undefined, `${pkg} must not be harness-owned any more`);
  });
}

test("no MCP server anywhere launches via npx", () => {
  for (const rel of [
    ["mcp-base.json"],
    ["engines", "godot", "mcp.json"],
    ["engines", "unity", "mcp.json"],
  ]) {
    for (const [name, srv] of Object.entries(readJson(".playdreams", ...rel).mcpServers))
      assert.notEqual(srv.command, "npx", `${name} still on npx — it will die silently`);
  }
});

// The external packages are a per-checkout install (gitignored), not repo content: a fresh clone
// or a worktree has none until `tool-currency.mjs install` runs. Skip only when nothing is
// installed at all; an install that exists but lacks a package still fails.
const EXT = nodePath.join(REPO_ROOT, EXTERNAL_DIR);
const EXTERNAL_INSTALLED =
  existsSync(nodePath.join(EXT, "active.json")) || existsSync(nodePath.join(EXT, "node_modules"));

test("every entry point the configs launch is actually present on disk", {
  skip: EXTERNAL_INSTALLED
    ? false
    : `no external MCP packages installed in this checkout (${EXTERNAL_DIR} has no active.json or node_modules; run node .playdreams/scripts/tool-currency.mjs install)`,
}, () => {
  // Only what this checkout's configuration launches: a requiresEnv server left out is not installed.
  const launched = Object.keys(buildMcpConfig({ root: REPO_ROOT }).mcpServers);
  for (const [name, , pkgArg] of VENDORED) {
    if (!launched.includes(name)) continue;
    const [pkg, bin] = pkgArg.split(":");
    const hit = resolveExternal(pkg, bin, { root: REPO_ROOT });
    assert.ok(
      hit?.entry && existsSync(hit.entry),
      `${pkg} missing — run: cd ${EXTERNAL_DIR} && npm install`,
    );
  }
});

test("composeMcp merges base then engine fragment", () => {
  const out = composeMcp({ mcpServers: { a: {}, b: {} } }, { mcpServers: { c: {} } });
  assert.deepEqual(Object.keys(out.mcpServers), ["a", "b", "c"]);
});

test("composeMcp: engine fragment overrides a clashing base key", () => {
  const out = composeMcp({ mcpServers: { a: { x: 1 } } }, { mcpServers: { a: { x: 2 } } });
  assert.equal(out.mcpServers.a.x, 2);
});

test("composeMcp tolerates empty/missing fragments", () => {
  assert.deepEqual(composeMcp({ mcpServers: { a: {} } }, {}).mcpServers, { a: {} });
  assert.deepEqual(composeMcp({}, {}).mcpServers, {});
});

// Minimal fake fs keyed by forward-slash rel path.
function fakeFs(files) {
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  return {
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error("ENOENT " + k);
    },
    existsSync: (p) => norm(p) in files,
  };
}

test("buildMcpConfig: Unity engine excludes the Godot server", () => {
  const fsLike = fakeFs({
    ".playdreams/config.json": JSON.stringify({ engine: "unity" }),
    ".playdreams/mcp-base.json": JSON.stringify({ mcpServers: { memory: {}, context7: {} } }),
    ".playdreams/engines/unity/mcp.json": JSON.stringify({ mcpServers: { unity: {} } }),
  });
  const out = buildMcpConfig({ fsLike, root: "." });
  assert.deepEqual(Object.keys(out.mcpServers), ["memory", "context7", "unity"]);
  assert.ok(!("pd-godot-engineering" in out.mcpServers));
});

test("buildMcpConfig: Godot engine takes its own fragment, not Unity's; never a pd- server", () => {
  const fsLike = fakeFs({
    ".playdreams/config.json": JSON.stringify({ engine: "godot" }),
    ".playdreams/mcp-base.json": JSON.stringify({ mcpServers: { memory: {} } }),
    ".playdreams/engines/godot/mcp.json": JSON.stringify({
      mcpServers: { "pd-godot-engineering": {}, gtool: {} },
    }),
  });
  const out = buildMcpConfig({ fsLike, root: "." });
  assert.deepEqual(Object.keys(out.mcpServers), ["memory", "gtool"]);
});

test("the shipped GoPeak adapter wires the optional Godot bridge from the vendored package", () => {
  const frag = readJson(".playdreams", "engines", "godot", "mcp.json");
  const adapter = readJson(".playdreams", "engines", "godot", "editor-bridges", "gopeak.json");
  // The bridge is adapter data now, never hardwired into the engine fragment.
  assert.equal(frag.mcpServers.gopeak, undefined, "the fragment does not hardwire the bridge");
  assert.equal(adapter.engine, "godot");
  assert.equal(adapter.default, true, "absent setting = GoPeak, as before");
  // server name is the upstream default 'gopeak' so a standalone install is the same entry (no duplicate)
  const bridge = adapter.mcpServers.gopeak;
  assert.ok(bridge, "gopeak entry exists");
  assert.ok(
    !frag.mcpServers["godot-bridge"],
    "no legacy godot-bridge alias (would collide on port 6505)",
  );
  // Was `npx -y gopeak` — deliberately unbundled to keep the ship surface small. But npx cannot run
  // from a harness inside a foreign monorepo, so "optional" silently meant "absent". Its tree is 3
  // pure-JS packages, so vendoring is cheap and it is now genuinely optional-but-present.
  assert.equal(bridge.command, "node", "vendored, never npx");
  assert.deepEqual(bridge.args, [SHIM, "--pkg", "gopeak:gopeak", "--map", "GODOT_PATH=GODOT_BIN"]);
  assert.match(bridge.description ?? "", /never a gate/i);
  // GODOT_PATH now arrives via the shim (from .env or a real OS var), NOT via a ${VAR} placeholder
  // the client can only expand from the OS env — which silently handed it an EMPTY path.
  assert.equal(bridge.env?.GODOT_PATH, undefined, "GODOT_PATH is the shim's job now");
  assert.equal(bridge.env?.GOPEAK_TOOL_PROFILE, "compact", "literal env values still pass through");
});

test("buildMcpConfig throws when the engine has no fragment", () => {
  const fsLike = fakeFs({
    ".playdreams/config.json": JSON.stringify({ engine: "unreal" }),
    ".playdreams/mcp-base.json": JSON.stringify({ mcpServers: {} }),
  });
  assert.throws(() => buildMcpConfig({ fsLike, root: "." }), /no MCP fragment for engine "unreal"/);
});

test("the shipped config is unified: playdreams, no pd- server", () => {
  assert.equal(readJson(".playdreams", "config.json").mcp?.unified, true);
  const names = Object.keys(buildMcpConfig({ root: REPO_ROOT }).mcpServers);
  assert.ok(names.includes("playdreams"), names.join(", "));
  assert.deepEqual(
    names.filter((n) => n.startsWith("pd-")),
    [],
  );
});

test("hosted upstreams live in hosted-upstreams.json, not the composed base", () => {
  const base = readJson(".playdreams", "mcp-base.json").mcpServers;
  for (const name of ["pd-game-design-knowledge", "pd-asset-bank", "pd-code-templates"])
    assert.equal(base[name], undefined, `${name} left mcp-base.json`);
  const up = readJson(
    ".playdreams",
    "scripts",
    "playdreams-mcp",
    "hosted-upstreams.json",
  ).upstreams;
  assert.deepEqual(up.map((u) => u.server).sort(), [
    "pd-asset-bank",
    "pd-code-templates",
    "pd-game-design-knowledge",
  ]);
});

test("the composed godot/unity/web configs hold no PD server name, old or new", () => {
  const real = {
    readFileSync: (p, enc) =>
      p.replaceAll("\\", "/").endsWith(".playdreams/config.json")
        ? JSON.stringify({ engine: real.engine })
        : readFileSync(p, enc),
    existsSync,
  };
  for (const engine of ["godot", "unity", "web"]) {
    real.engine = engine;
    const names = Object.keys(buildMcpConfig({ fsLike: real, root: REPO_ROOT }).mcpServers);
    for (const old of Object.keys(RENAMED)) assert.ok(!names.includes(old), `${engine}: ${old}`);
    assert.deepEqual(
      names.filter((n) => n.startsWith("pd-")),
      [],
      engine,
    );
  }
});

test("mcp-build composes playdreams for godot, unity and web", () => {
  const entry = {
    type: "stdio",
    command: "node",
    args: [".playdreams/scripts/playdreams-mcp/server.mjs"],
  };
  for (const engine of ["godot", "unity", "web"]) {
    const fsLike = {
      readFileSync: (p, enc) =>
        p.replaceAll("\\", "/").endsWith(".playdreams/config.json")
          ? JSON.stringify({ engine })
          : readFileSync(p, enc),
      existsSync,
    };
    const composed = buildMcpConfig({ fsLike, root: REPO_ROOT }).mcpServers;
    assert.deepEqual(composed.playdreams, entry, engine);
  }
});
