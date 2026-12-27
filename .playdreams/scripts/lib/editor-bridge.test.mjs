// @policy-test
// THE EDITOR BRIDGE IS REPLACEABLE. The bridge is a setting (config.json `editorBridge`) over adapter
// data: "none" composes, detects, installs and port-checks nothing; a second adapter swaps in with
// no code change; absent keeps the engine default byte for byte. The last test pins that no shipped
// script or hook names the default bridge (HARNESS-REPO-ONLY: a game project may customize them).
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildMcpConfig } from "../mcp-build.mjs";
import { mcpExternalDeps } from "../preflight.mjs";
import { projectContext } from "../tool-detect.mjs";
import { projectUses, TOOLS } from "../tool-registry.mjs";
import {
  bridgeSettingOf,
  installedAdapters,
  readBridgeAdapters,
  resolveBridge,
  validAdapter,
  withEditorBridge,
} from "./editor-bridge.mjs";
import { activePortSpec, bridgePreflight } from "./editor-bridge-port.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DEFAULT_ID = installedAdapters().find((a) => a.engine === "godot" && a.default)?.id;
const DEFAULT_SERVER = installedAdapters().find((a) => a.id === DEFAULT_ID)?.server;
const FAKE = {
  id: "fake-bridge",
  engine: "godot",
  label: "Fake",
  mcpServers: { "fake-bridge": { type: "stdio", command: "node", args: ["fake.mjs"] } },
  port: { env: ["FAKE_BRIDGE_PORT"], default: 7100, processMatch: ["fake-bridge"] },
};

// The real repo tree, with a few files replaced or added (relative paths, forward slashes).
function overlayFs(over) {
  const rel = (p) => nodePath.relative(REPO, nodePath.resolve(p)).replaceAll("\\", "/");
  return {
    existsSync: (p) => rel(p) in over || nodeFs.existsSync(p),
    readFileSync: (p, enc) => (rel(p) in over ? over[rel(p)] : nodeFs.readFileSync(p, enc)),
    readdirSync: (p) => {
      const r = rel(p);
      const extra = Object.keys(over)
        .filter((k) => nodePath.posix.dirname(k) === r)
        .map((k) => nodePath.posix.basename(k));
      const real = nodeFs.existsSync(p) ? nodeFs.readdirSync(p) : [];
      if (!real.length && !extra.length && !nodeFs.existsSync(p)) throw new Error(`ENOENT ${p}`);
      return [...new Set([...real, ...extra])];
    },
  };
}
const realConfig = JSON.parse(nodeFs.readFileSync(nodePath.join(REPO, ".playdreams/config.json")));
const composeWith = (config, extra = {}) =>
  buildMcpConfig({
    root: REPO,
    fsLike: overlayFs({ ".playdreams/config.json": JSON.stringify(config), ...extra }),
  });

test("the shipped Godot default adapter is valid and resolves when the setting is absent", () => {
  assert.ok(DEFAULT_ID, "a default godot adapter ships");
  assert.equal(resolveBridge({ engine: "godot" }, installedAdapters()).id, DEFAULT_ID);
  assert.equal(resolveBridge({ engine: "unity" }, installedAdapters()).id, null);
  assert.equal(validAdapter({ id: "x", engine: "godot", mcpServers: {} }), null, "one server");
  assert.equal(validAdapter({ id: "Bad Id", engine: "godot", mcpServers: { a: {} } }), null);
});

test("bridgeSettingOf: absent = default, none/null = none, string or {id}", () => {
  assert.equal(bridgeSettingOf({}), undefined);
  assert.equal(bridgeSettingOf({ editorBridge: "none" }), null);
  assert.equal(bridgeSettingOf({ editorBridge: null }), null);
  assert.equal(bridgeSettingOf({ editorBridge: { id: "none" } }), null);
  assert.equal(bridgeSettingOf({ editorBridge: "fake-bridge" }), "fake-bridge");
  assert.equal(bridgeSettingOf({ editorBridge: { id: "fake-bridge" } }), "fake-bridge");
});

test("an unknown or wrong-engine bridge is a compose error, never a silent default", () => {
  assert.match(resolveBridge({ engine: "godot", editorBridge: "nope" }, []).error, /no adapter/);
  const unity = { engine: "unity", editorBridge: DEFAULT_ID };
  assert.match(resolveBridge(unity, installedAdapters()).error, /godot bridge/);
  assert.throws(() => composeWith({ ...realConfig, editorBridge: "nope" }), /no adapter/);
});

// New projects copy this config; an existing one keeps its own, where absent still means the default.
const { editorBridge: shippedBridge, ...noSetting } = realConfig;

test('the shipped config says "none" and composes exactly the checked-in .mcp.json', () => {
  assert.equal(shippedBridge, "none");
  const want = JSON.parse(nodeFs.readFileSync(nodePath.join(REPO, ".mcp.json"), "utf8"));
  assert.deepEqual(composeWith(realConfig), want);
});

test("a Godot config without the setting still gets the default bridge (existing projects unchanged)", () => {
  assert.ok(DEFAULT_SERVER in composeWith({ ...noSetting, engine: "godot" }).mcpServers);
});

test('the shipped "none" leaves Unity and web as they were: the same servers, Unity\'s own included', () => {
  for (const engine of ["unity", "web"]) {
    const out = composeWith({ ...realConfig, engine });
    assert.deepEqual(out, composeWith({ ...noSetting, engine }), engine);
    assert.equal("unity" in out.mcpServers, engine === "unity", engine);
  }
});

test('editorBridge "none" composes no bridge and nothing else changes', () => {
  const withDefault = composeWith(noSetting).mcpServers;
  const none = composeWith({ ...realConfig, editorBridge: "none" }).mcpServers;
  assert.ok(DEFAULT_SERVER in withDefault);
  assert.ok(!(DEFAULT_SERVER in none));
  const rest = { ...withDefault };
  delete rest[DEFAULT_SERVER];
  assert.deepEqual(none, rest);
});

test("a second adapter swaps in from data alone (project-owned .playdreams/editor-bridges/)", () => {
  const out = composeWith(
    { ...realConfig, editorBridge: { id: "fake-bridge" } },
    { ".playdreams/editor-bridges/fake-bridge.json": JSON.stringify(FAKE) },
  ).mcpServers;
  assert.deepEqual(out["fake-bridge"], FAKE.mcpServers["fake-bridge"]);
  assert.ok(!(DEFAULT_SERVER in out), "the default bridge is gone");
  // the stale-fragment guard: a bridge server left in an old fragment never outlives a swap
  const stale = withEditorBridge(
    { mcpServers: { [DEFAULT_SERVER]: {}, other: {} } },
    [...installedAdapters(), validAdapter(FAKE)],
    validAdapter(FAKE),
  );
  assert.deepEqual(Object.keys(stale.mcpServers).sort(), ["fake-bridge", "other"]);
});

test('mcp-user.json `"<name>": null` removes a composed server', () => {
  const user = { mcpServers: { context7: null, mine: { command: "node", args: ["m.mjs"] } } };
  const out = composeWith(realConfig, {
    ".playdreams/mcp-user.json": JSON.stringify(user),
  }).mcpServers;
  assert.ok(!("context7" in out));
  assert.deepEqual(out.mine, user.mcpServers.mine);
});

test('"none" drops the bridge from tool currency, detection and the port preflight', () => {
  const root = makeTempDir("editor-bridge-none-");
  nodeFs.mkdirSync(nodePath.join(root, ".playdreams"), { recursive: true });
  const cfg = (v) =>
    nodeFs.writeFileSync(nodePath.join(root, ".playdreams/config.json"), JSON.stringify(v));
  const env = { PATH: "" };
  cfg({ engine: "godot" });
  const pkg = TOOLS[DEFAULT_ID].pkg;
  assert.ok(mcpExternalDeps(root, { env }).missing.includes(pkg), "default: the bridge is needed");
  cfg({ engine: "godot", editorBridge: "none" });
  const ctx = projectContext(root);
  assert.equal(ctx.editorBridge, null);
  assert.equal(projectUses(TOOLS[DEFAULT_ID], ctx), false);
  assert.ok(!mcpExternalDeps(root, { env }).missing.includes(pkg), "none: not needed");
  assert.equal(activePortSpec(root), null);
  assert.equal(bridgePreflight({ spec: activePortSpec(root) }), null);
  // a swapped adapter brings its own port data
  nodeFs.mkdirSync(nodePath.join(root, ".playdreams/editor-bridges"), { recursive: true });
  nodeFs.writeFileSync(
    nodePath.join(root, ".playdreams/editor-bridges/fake-bridge.json"),
    JSON.stringify(FAKE),
  );
  cfg({ engine: "godot", editorBridge: "fake-bridge" });
  assert.equal(readBridgeAdapters(root).find((a) => a.id === "fake-bridge")?.server, "fake-bridge");
  const spec = activePortSpec(root);
  const off = bridgePreflight({ env: { FAKE_BRIDGE_PORT: "7101" }, platform: "linux", spec });
  assert.deepEqual([off.port, off.verdict, spec.label], [7101, "unknown", "Fake"]);
  assert.equal(projectUses(TOOLS[DEFAULT_ID], projectContext(root)), false);
});

test("no shipped script or hook names the default bridge (only its adapter data does)", () => {
  if (!nodeFs.existsSync(nodePath.join(REPO, "harness-dev"))) return; // harness repo only
  // tool-health-fixtures.mjs is test support, not a code path: it rebuilds the recorded 2026-11-23
  // dev-box tree (that exact package at a below-floor version) for the tool-health tests.
  const ALLOW = new Set([".playdreams/scripts/lib/tool-health-fixtures.mjs"]);
  const word = new RegExp(DEFAULT_ID, "i");
  const hits = [];
  const walk = (rel) => {
    for (const e of nodeFs.readdirSync(nodePath.join(REPO, rel), { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(r);
      } else if (/\.mjs$/.test(e.name) && !/\.test\.mjs$/.test(e.name) && !ALLOW.has(r)) {
        if (word.test(nodeFs.readFileSync(nodePath.join(REPO, r), "utf8"))) hits.push(r);
      }
    }
  };
  for (const dir of [".playdreams/scripts", ".playdreams/hooks"]) walk(dir);
  assert.deepEqual(hits, [], `name the bridge only in its adapter: ${hits.join(", ")}`);
});

test("a stale port says whether the dead owner was one this harness leased", () => {
  const spec = { id: "fake-bridge", label: "Fake", env: ["FAKE_BRIDGE_PORT"], default: 7100 };
  const runner = () => ({ listening: true, ownerAlive: false, owningPid: 4321 });
  const base = { env: {}, platform: "win32", runner, spec, root: "/r" };
  const ours = bridgePreflight({ ...base, leaseLookup: (_r, pid) => (pid === 4321 ? {} : null) });
  assert.deepEqual([ours.verdict, ours.ownerWasOurs], ["stale", true]);
  assert.match(ours.message, /one this harness started/);
  const theirs = bridgePreflight({ ...base, leaseLookup: () => null });
  assert.deepEqual([theirs.verdict, theirs.ownerWasOurs], ["stale", false]);
  assert.match(theirs.message, /not one this harness started/);
});
