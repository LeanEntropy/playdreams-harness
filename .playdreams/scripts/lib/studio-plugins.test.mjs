import assert from "node:assert/strict";
import fs from "node:fs";
import { makeTempDir } from "./test-tmp.mjs";
import path from "node:path";
import { test } from "node:test";
import { ACTIONS, invoke, toolsFor } from "../playdreams-mcp/action-registry.mjs";
import { extraAsset, extraAssetListed } from "../sprite-studio-shell-assets.mjs";
import {
  loadStudioPlugins,
  optedIn,
  pluginExtensions,
  pluginScriptTags,
  resetStudioPlugins,
  withPlugins,
} from "./studio-plugins.mjs";

const quiet = { log: () => {} };
const ON = { PD_STUDIO_PLUGINS: "1" };

function devRoot({ markers = true } = {}) {
  const root = makeTempDir("pd-plugins-");
  if (markers) {
    fs.mkdirSync(path.join(root, ".playdreams"), { recursive: true });
    fs.writeFileSync(path.join(root, ".playdreams", "template-manifest.json"), "{}");
    fs.mkdirSync(path.join(root, "harness-dev", "private-overlay"), { recursive: true });
    fs.writeFileSync(path.join(root, "harness-dev", "_harness-dev.md"), "dev");
    fs.writeFileSync(path.join(root, "harness-dev", "private-overlay", "overlay.json"), "{}");
  }
  return root;
}
const pluginsDir = (root) =>
  path.join(root, "harness-dev", "private-overlay", ".playdreams", "scripts", "studio-plugins");

function addPlugin(root, id, { manifest = {}, code } = {}) {
  const dir = path.join(pluginsDir(root), id);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "assets", "page.js"), "export {};\n");
  const m = {
    id,
    actions: ["studio_fixture_ping"],
    assets: ["assets/page.js"],
    entryScripts: ["assets/page.js"],
    ...manifest,
  };
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(m));
  fs.writeFileSync(
    path.join(dir, "plugin.mjs"),
    code ??
      `globalThis.__pdPluginImported = (globalThis.__pdPluginImported ?? 0) + 1;
export const actions = [{ name: "studio_fixture_ping", kind: "domain", scope: "read", paid: false, destructive: false, description: "ping", schema: { type: "object", properties: {}, additionalProperties: false }, handler: async () => ({ pong: true }) }];
export const extension = { summary: "fixture", cli: "node fixture.mjs" };
`,
  );
  return dir;
}

test("no plugin: nothing loads and every export answers as core", async (t) => {
  t.after(resetStudioPlugins);
  const plain = devRoot({ markers: false });
  addPlugin(plain, "fixture");
  assert.deepEqual(await loadStudioPlugins(plain, { env: ON, ...quiet }), []);
  assert.equal(withPlugins(ACTIONS), ACTIONS);
  assert.equal(pluginScriptTags("/x/"), "");
  assert.deepEqual(pluginExtensions(), []);
  assert.equal(toolsFor({ forward: async () => null }).length, ACTIONS.length);
});

test("markers without the opt-in, or an explicit 0, load nothing and import nothing", async (t) => {
  t.after(resetStudioPlugins);
  const root = devRoot();
  addPlugin(root, "fixture");
  globalThis.__pdPluginImported = 0;
  assert.deepEqual(await loadStudioPlugins(root, { env: {}, ...quiet }), []);
  assert.deepEqual(
    await loadStudioPlugins(root, { env: { PD_STUDIO_PLUGINS: "0" }, ...quiet }),
    [],
  );
  assert.equal(globalThis.__pdPluginImported, 0);
  assert.equal(optedIn(root, { env: {} }), false);
  fs.writeFileSync(path.join(root, "harness-dev", ".studio-plugins-enabled"), "");
  assert.equal(optedIn(root, { env: {} }), true, "the untracked marker file opts in");
});

test("a valid plugin: actions, page script, served asset, extension", async (t) => {
  t.after(resetStudioPlugins);
  const root = devRoot();
  addPlugin(root, "fixture");
  const got = await loadStudioPlugins(root, { env: ON, ...quiet });
  assert.deepEqual(
    got.map((p) => p.id),
    ["fixture"],
  );
  assert.ok(withPlugins(ACTIONS).some((a) => a.name === "studio_fixture_ping"));
  assert.deepEqual(await invoke("studio_fixture_ping", {}, { via: "mcp" }), { pong: true });
  assert.match(
    pluginScriptTags("/a/"),
    /<script type="module" src="\/a\/plugin-fixture\/assets\/page\.js"><\/script>/,
  );
  assert.equal(extraAssetListed("plugin-fixture/assets/page.js"), true);
  const hit = await extraAsset("plugin-fixture/assets/page.js", {});
  assert.equal(fs.readFileSync(hit.abs, "utf8"), "export {};\n");
  assert.equal(await extraAsset("plugin-fixture/../plugin.json", {}), null, "traversal is a 404");
  assert.equal(await extraAsset("plugin-fixture/plugin.mjs", {}), null, "undeclared files 404");
  assert.deepEqual(pluginExtensions(), [
    { id: "fixture", summary: "fixture", cli: "node fixture.mjs" },
  ]);
  resetStudioPlugins();
  assert.equal(extraAssetListed("plugin-fixture/assets/page.js"), false, "unregistered on reset");
});

test("an invalid plugin.json is refused before its code is imported", async (t) => {
  t.after(resetStudioPlugins);
  const root = devRoot();
  addPlugin(root, "fixture", { manifest: { actions: ["art_generate_image"] } });
  addPlugin(root, "other", { manifest: { id: "wrong" } });
  addPlugin(root, "third", { manifest: { assets: ["../escape.js"] } });
  globalThis.__pdPluginImported = 0;
  const lines = [];
  assert.deepEqual(await loadStudioPlugins(root, { env: ON, log: (m) => lines.push(m) }), []);
  assert.equal(globalThis.__pdPluginImported, 0);
  assert.equal(lines.length, 3);
  assert.match(lines.join("\n"), /collides with a core action/);
});

test("exported actions must equal the declared ones", async (t) => {
  t.after(resetStudioPlugins);
  const root = devRoot();
  addPlugin(root, "fixture", { code: "export const actions = [];\n" });
  const lines = [];
  assert.deepEqual(await loadStudioPlugins(root, { env: ON, log: (m) => lines.push(m) }), []);
  assert.match(lines[0], /differ from plugin.json/);
});

test("a plugin dir linked from outside the overlay is refused", async (t) => {
  t.after(resetStudioPlugins);
  const root = devRoot();
  const outside = devRoot({ markers: false });
  const real = addPlugin(outside, "fixture");
  fs.mkdirSync(pluginsDir(root), { recursive: true });
  try {
    fs.symlinkSync(real, path.join(pluginsDir(root), "fixture"), "junction");
  } catch {
    t.skip("links are not available here");
    return;
  }
  const lines = [];
  assert.deepEqual(await loadStudioPlugins(root, { env: ON, log: (m) => lines.push(m) }), []);
  assert.match(lines[0], /outside/);
});
