import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { WRITE_ACTIONS } from "../../hooks/mcp-action-gate.mjs";
import { fromUnified } from "../lib/pd-tool-names.mjs";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { createGodotBridge, DEFAULT_BUNDLE, godotCatalogue } from "./godot-bridge.mjs";
import { startServer } from "./server.mjs";
import { makeProject, rpcPipes, waitFor } from "./studio-testkit.mjs";

// A non-Godot project never receives the Godot tree (engine-files rule): those tests skip there.
const NEEDS_BUNDLE = {
  skip: existsSync(DEFAULT_BUNDLE) ? false : "the Godot tree is withheld here",
};
const text = (r) => r.content.map((c) => c.text).join("\n");

test(
  "every bundled Godot tool is pinned, and the pin matches the action gate",
  NEEDS_BUNDLE,
  async () => {
    const { ALL_TOOLS } = await import(pathToFileURL(DEFAULT_BUNDLE).href);
    const cat = godotCatalogue();
    assert.deepEqual(
      cat.map((t) => fromUnified(t.name).tool).sort(),
      ALL_TOOLS.map((t) => t.name).sort(),
    );
    // A tool without readOnlyHint is a writer: mcp-action-gate must gate it, and vice versa.
    for (const t of cat) {
      const base = fromUnified(t.name).tool;
      assert.equal(t.annotations?.readOnlyHint === true, !WRITE_ACTIONS.has(base), t.name);
    }
  },
);

test(
  "load() lists the pinned tools with annotations; none is always loaded, validate_gdscript is gone",
  NEEDS_BUNDLE,
  async () => {
    const tools = await createGodotBridge().load();
    const by = new Map(tools.map((t) => [t.name, t]));
    assert.equal(tools.length, godotCatalogue().length);
    assert.equal(tools.length, 23);
    assert.equal(by.has("godot_validate_gdscript"), false);
    assert.ok(
      tools.every((t) => !t._meta?.["anthropic/alwaysLoad"]),
      "no alwaysLoad entry",
    );
    assert.equal(by.get("godot_get_server_info").annotations.readOnlyHint, true);
    assert.equal(by.get("godot_create_scene").annotations.readOnlyHint, false);
    assert.ok(by.get("godot_create_scene").inputSchema.properties.project_path);
  },
);

test("a withheld Godot tree degrades to 'godot tools absent', never a throw", async () => {
  const bridge = createGodotBridge({
    bundlePath: join(makeTempDir("godot-gone-"), "dispatch.mjs"),
  });
  assert.deepEqual(await bridge.load(), []);
  assert.equal(bridge.status().state, "absent");
  assert.match(bridge.status().reason, /not installed/);
});

test("a bundle tool missing from the pinned catalogue is never listed", async () => {
  const dir = makeTempDir("godot-fake-");
  const bundlePath = join(dir, "dispatch.mjs");
  writeFileSync(
    bundlePath,
    [
      'export const ALL_TOOLS = [{ name: "create_scene", inputSchema: {} }, { name: "wipe_disk", inputSchema: {} }];',
      "export async function callTool(name) { return { content: [{ type: 'text', text: name }] }; }",
    ].join("\n"),
  );
  const names = (await createGodotBridge({ bundlePath }).load()).map((t) => t.name);
  assert.deepEqual(names, ["godot_create_scene"]);
});

// The indexer needs web-tree-sitter from .playdreams/mcp-servers/node_modules. A resolve hook makes
// it unresolvable in a child, whatever this checkout holds: the indexer answers "not installed" and
// every other Godot tool still works.
test(
  "without web-tree-sitter the indexer tools answer 'not installed' and the rest work",
  NEEDS_BUNDLE,
  () => {
    const dir = makeTempDir("godot-nots-");
    const hooks = join(dir, "hooks.mjs");
    writeFileSync(
      hooks,
      'export async function resolve(s, c, next) { if (s === "web-tree-sitter") throw Object.assign(new Error("gone"), { code: "ERR_MODULE_NOT_FOUND" }); return next(s, c); }\n',
    );
    const reg = join(dir, "register.mjs");
    writeFileSync(
      reg,
      `import { register } from "node:module"; register(${JSON.stringify(pathToFileURL(hooks).href)});\n`,
    );
    const body = `
    const { createGodotBridge } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "godot-bridge.mjs")).href)});
    const by = new Map((await createGodotBridge().load()).map((t) => [t.name, t]));
    const idx = await by.get("godot_get_project_index").handler({ project_path: ${JSON.stringify(dir)} });
    const info = await by.get("godot_get_server_info").handler({});
    process.stdout.write(JSON.stringify({ idx, info }));`;
    const r = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(reg).href, "--input-type=module", "-e", body],
      {
        encoding: "utf8",
        env: spawnEnvForTests(process.env),
        windowsHide: true,
      },
    );
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.slice(r.stdout.indexOf('{"idx"')));
    assert.equal(out.idx.isError, true);
    assert.match(text(out.idx), /not installed/);
    assert.notEqual(out.info.isError, true);
    assert.match(text(out.info), /"total_tools": 23/);
  },
);

async function listFor(config, opts = {}) {
  const root = makeProject();
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(config));
  const pipes = rpcPipes();
  const srv = await startServer({ root, ...pipes, watch: false, ...opts });
  await pipes.init();
  const names = (await pipes.call("tools/list", {})).result.tools.map((t) => t.name);
  pipes.input.end();
  await srv.done;
  return names;
}

test(
  "a web project lists no godot_* tool; a full Godot project lists them all",
  NEEDS_BUNDLE,
  async () => {
    assert.deepEqual(
      (await listFor({ engine: "web" })).filter((n) => n.startsWith("godot_")),
      [],
    );
    const godot = (await listFor({ engine: "godot" })).filter((n) => n.startsWith("godot_"));
    assert.deepEqual(
      godot.sort(),
      godotCatalogue()
        .map((t) => t.name)
        .sort(),
    );
    const art = await listFor({ engine: "godot", installProfile: "art" });
    assert.deepEqual(
      art.filter((n) => n.startsWith("godot_")),
      [],
    );
  },
);

test(
  "an engine switch lists the Godot tools via list_changed, with no restart",
  NEEDS_BUNDLE,
  async () => {
    const root = makeProject();
    const cfg = join(root, ".playdreams", "config.json");
    writeFileSync(cfg, JSON.stringify({ engine: "web" }));
    const pipes = rpcPipes();
    const srv = await startServer({ root, ...pipes, debounceMs: 20 });
    await pipes.init();
    const list = async () => (await pipes.call("tools/list", {})).result.tools.map((t) => t.name);
    assert.ok(!(await list()).includes("godot_create_scene"));
    writeFileSync(cfg, JSON.stringify({ engine: "godot" }));
    await waitFor(() => pipes.notes.some((n) => n.method === "notifications/tools/list_changed"));
    assert.ok((await list()).includes("godot_create_scene"));
    const r = (await pipes.call("tools/call", { name: "godot_get_server_info", arguments: {} }))
      .result;
    assert.match(text(r), /godot-game-engineering/);
    writeFileSync(cfg, JSON.stringify({ engine: "web" }));
    await waitFor(async () => !(await list()).includes("godot_create_scene"));
    pipes.input.end();
    await srv.done;
  },
);

test("the bridge imports only the bundle, never tsx or a .ts source", () => {
  const src = readFileSync(join(import.meta.dirname, "godot-bridge.mjs"), "utf8")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  assert.doesNotMatch(src, /tsx|\.ts["'`]/);
  assert.match(src, /godot-game-engineering\/dist\/dispatch\.mjs"/);
});
