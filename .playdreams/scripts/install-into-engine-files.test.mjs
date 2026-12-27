// REAL temp dirs: install() withholds files only another engine can use, removes the STOCK copies
// an older engine-blind install left behind, and keeps (and names) any copy the project changed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent, includeCodeTemplatesFor, install } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const SHARED = ".playdreams/scripts/shared.mjs";
const G_EXT = ".playdreams/engines/godot/agent-extensions/_godot-x.md";
const G_MCP = ".playdreams/engines/godot/mcp.json";
const W_MCP = ".playdreams/engines/web/mcp.json";
const W_DOC = ".playdreams/engines/web/README.md";
const U_DOC = ".playdreams/engines/unity/README.md";
const SERVER = ".playdreams/mcp-servers/godot-game-engineering/server.ts";
const RECIPE = ".playdreams/mcp-servers/godot-game-engineering/resources/r.json";
const TPL = ".playdreams/code-templates/popup_kit/popup.gd";
const SHOT = "autoloads/screenshot.gd";

const CURRENT = {
  [SHARED]: "export const shared = 1;\n",
  [G_EXT]: "# godot only\n",
  [G_MCP]: '{ "mcpServers": {} }\n',
  [W_MCP]: '{ "mcpServers": {} }\n',
  [W_DOC]: "# web only\n",
  [U_DOC]: "# unity only\n",
  [SERVER]: "// server v2\n",
  [RECIPE]: '{ "v": 2 }\n',
  [TPL]: "extends Node # v2\n",
  [SHOT]: "extends Node # shot v2\n",
};
// Historical stock versions, as gen-stock-hashes / gen-seed-hashes would ship them.
const OLD = {
  [SERVER]: "// server v1\n",
  [TPL]: "extends Node # v1\n",
  [SHOT]: "extends Node # shot v1\n",
  [W_DOC]: "# web only v1\n",
};

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const has = (root, rel) => existsSync(join(root, rel));

function makeSource(root) {
  for (const [rel, text] of Object.entries(CURRENT)) put(root, rel, text);
  const manifest = {
    templateVersion: "9.9.9",
    managed: {
      directories: [
        ".playdreams/engines/",
        ".playdreams/mcp-servers/godot-game-engineering/",
        ".playdreams/code-templates/",
      ],
      files: [SHARED, SHOT, ".playdreams/template-manifest.json"],
    },
  };
  put(root, ".playdreams/template-manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  const stock = (rel) => [hashContent(OLD[rel]), hashContent(CURRENT[rel])];
  put(
    root,
    ".playdreams/stock-hashes.json",
    `${JSON.stringify({ [SERVER]: stock(SERVER), [TPL]: stock(TPL), [W_DOC]: stock(W_DOC) })}\n`,
  );
  put(root, ".playdreams/seed-hashes.json", `${JSON.stringify({ [SHOT]: stock(SHOT) })}\n`);
}

function withDirs(fn) {
  const src = makeTempDir("eng-src-");
  const tgt = makeTempDir("eng-tgt-");
  try {
    makeSource(src);
    fn(src, tgt);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(tgt, { recursive: true, force: true });
  }
}
const run = (src, tgt, engine, extra = {}) =>
  install({
    sourceRoot: src,
    targetRoot: tgt,
    engine,
    migrateExternal: false,
    gitTracked: () => [],
    ...extra,
  });

test("a fresh web install withholds godot/unity-only files and keeps shared ones", () => {
  withDirs((src, tgt) => {
    const r = run(src, tgt, "web");
    for (const rel of [G_EXT, U_DOC, SERVER, RECIPE, TPL, SHOT])
      assert.ok(!has(tgt, rel), `${rel} withheld`);
    for (const rel of [SHARED, G_MCP, W_MCP, W_DOC]) assert.ok(has(tgt, rel), `${rel} shipped`);
    assert.equal(r.engineForeignSkipped, 6);
    assert.deepEqual(r.engineForeignRemoved, []);
    assert.deepEqual(r.engineForeignKept, []);
    assert.deepEqual(r.wrongEngineSeeds, [], "a known engine settles seeds in the foreign buckets");
  });
});

test("updating a web project removes stock godot-only copies, keeps and names customized ones", () => {
  withDirs((src, tgt) => {
    put(tgt, G_EXT, CURRENT[G_EXT]); // current stock (no hash entry: matched by the source bytes)
    put(tgt, SERVER, OLD[SERVER]); // historical stock (stock-hashes.json)
    put(tgt, RECIPE, '{ "mine": true }\n'); // no hash entry, differs: unproven -> kept
    put(tgt, TPL, "extends Node # my edit\n"); // customized
    put(tgt, SHOT, OLD[SHOT]); // historical stock seed (seed-hashes.json)
    const r = run(src, tgt, "web");
    assert.deepEqual(r.engineForeignRemoved.sort(), [G_EXT, SERVER, SHOT].sort());
    assert.deepEqual(r.engineForeignKept.sort(), [RECIPE, TPL].sort());
    for (const rel of [G_EXT, SERVER, SHOT]) assert.ok(!has(tgt, rel), `${rel} removed`);
    assert.equal(readFileSync(join(tgt, TPL), "utf8"), "extends Node # my edit\n");
    assert.ok(!has(tgt, ".playdreams/engines/godot/agent-extensions"), "emptied dir removed");
    assert.ok(!has(tgt, "autoloads"), "emptied seed dir removed");
    assert.ok(has(tgt, G_MCP), "shared switch metadata still ships");
  });
});

test("a dry run reports the engine-foreign removals but deletes nothing", () => {
  withDirs((src, tgt) => {
    put(tgt, SERVER, OLD[SERVER]);
    const r = run(src, tgt, "web", { dryRun: true });
    assert.deepEqual(r.engineForeignRemoved, [SERVER]);
    assert.ok(has(tgt, SERVER));
  });
});

test("an unknown engine ships every engine's files (fail open); tagged seeds stay fail-closed", () => {
  withDirs((src, tgt) => {
    put(tgt, W_DOC, OLD[W_DOC]);
    const r = run(src, tgt, null);
    for (const rel of [G_EXT, U_DOC, W_DOC, SERVER, RECIPE, TPL]) assert.ok(has(tgt, rel), rel);
    assert.ok(!has(tgt, SHOT), "engine-tagged seed withheld from an unknown engine");
    assert.equal(r.engineForeignSkipped, 0);
    assert.deepEqual(r.engineForeignRemoved, []);
  });
});

test("installing with godot (an engine switch) adds godot files and removes stock web-only ones", () => {
  withDirs((src, tgt) => {
    run(src, tgt, "web");
    put(tgt, U_DOC, "# a unity doc I wrote\n");
    const r = run(src, tgt, "godot");
    for (const rel of [G_EXT, SERVER, RECIPE, TPL, SHOT]) assert.ok(has(tgt, rel), `${rel} added`);
    assert.ok(!has(tgt, W_DOC), "stock web-only file removed");
    assert.deepEqual(r.engineForeignRemoved, [W_DOC]);
    assert.deepEqual(r.engineForeignKept, [U_DOC]);
    assert.ok(has(tgt, W_MCP), "shared web mcp.json stays");
  });
});

test("includeCodeTemplatesFor is a thin wrapper over the ownership table", () => {
  assert.equal(includeCodeTemplatesFor("godot"), true);
  assert.equal(includeCodeTemplatesFor("unity"), false);
  assert.equal(includeCodeTemplatesFor("web"), false);
  assert.equal(includeCodeTemplatesFor(null), true);
});

// --- a command that cannot work in a project is not listed there (lib/listed-commands.mjs) ---
const CMD = (name) => `.claude/commands/${name}.md`;
const STATUS = CMD("game-status");
const UPGRADE = CMD("upgrade-engine");
const HARNESS_ONLY = [CMD("install-to-existing-game"), CMD("test-existing-game")];
const CMDS = [STATUS, ...HARNESS_ONLY, UPGRADE].sort();
const setConfig = (root, c) => put(root, ".playdreams/config.json", `${JSON.stringify(c)}\n`);
const listed = (root) => CMDS.filter((c) => has(root, c));

function withCommands(fn) {
  withDirs((src, tgt) => {
    const readSrc = (rel) => JSON.parse(readFileSync(join(src, rel), "utf8"));
    for (const c of CMDS) put(src, c, `${c} v2\n`);
    put(src, ".playdreams/engines/web/track.json", '{ "commands": ["game-status.md"] }\n');
    const m = readSrc(".playdreams/template-manifest.json");
    m.managed.files.push(...CMDS);
    put(src, ".playdreams/template-manifest.json", JSON.stringify(m));
    for (const [file, cmds] of [
      [".playdreams/stock-hashes.json", [UPGRADE, STATUS]],
      [".playdreams/seed-hashes.json", HARNESS_ONLY],
    ]) {
      const h = readSrc(file);
      for (const c of cmds) h[c] = [hashContent(`${c} v1\n`), hashContent(`${c} v2\n`)];
      put(src, file, JSON.stringify(h));
    }
    fn(src, tgt);
  });
}

for (const [engine, want] of [
  ["unity", [STATUS]],
  ["godot", [STATUS, UPGRADE]],
  ["web", [STATUS]],
  [null, [STATUS, UPGRADE]],
])
  test(`a fresh ${engine ?? "unknown-engine"} install lists only the commands that work there`, () => {
    withCommands((src, tgt) => {
      run(src, tgt, engine);
      assert.deepEqual(listed(tgt), want);
    });
  });

test("an update removes untouched hidden commands, names them, and keeps an edited one", () => {
  withCommands((src, tgt) => {
    const [INSTALL, TEST] = HARNESS_ONLY;
    put(tgt, UPGRADE, `${UPGRADE} v1\n`); // an older stock version
    put(tgt, INSTALL, `${INSTALL} v2\n`);
    put(tgt, TEST, "my own version\n");
    run(src, tgt, "unity", { dryRun: true });
    assert.ok(has(tgt, UPGRADE) && has(tgt, INSTALL), "a dry run removes nothing");
    const lines = [];
    const { log } = console;
    console.log = (l) => lines.push(l);
    let r;
    try {
      r = run(src, tgt, "unity");
    } finally {
      console.log = log;
    }
    assert.deepEqual(listed(tgt), [STATUS, TEST].sort());
    assert.equal(readFileSync(join(tgt, TEST), "utf8"), "my own version\n");
    assert.ok(!has(tgt, `${TEST}.harness-new`), "nothing pending beside it");
    assert.deepEqual(r.retiredKept, [TEST]);
    const said = lines.join("\n");
    assert.match(said, /removed \/install-to-existing-game, \/upgrade-engine/);
    assert.match(said, /kept your edited \/test-existing-game/);
    assert.match(said, /commands\.showAll/);
  });
});

test("commands.showAll brings the commands back after removal and keeps them across a switch", () => {
  withCommands((src, tgt) => {
    put(tgt, UPGRADE, `${UPGRADE} v2\n`);
    run(src, tgt, "unity");
    assert.deepEqual(listed(tgt), [STATUS]);
    setConfig(tgt, { engine: "unity", commands: { showAll: true } });
    for (const engine of ["unity", "godot", "web", "unity"]) {
      run(src, tgt, engine);
      assert.deepEqual(listed(tgt), CMDS, `installed for ${engine}`);
    }
    setConfig(tgt, { engine: "unity", commands: { showAll: "yes" } });
    run(src, tgt, "unity");
    assert.deepEqual(listed(tgt), [STATUS], "only true lists them all");
  });
});

test("the harness repo itself keeps the commands that run from it", () => {
  withCommands((src, tgt) => {
    put(tgt, ".playdreams/template-manifest.json", "{}\n");
    put(tgt, "harness-dev/_harness-dev.md", "# dev\n");
    put(tgt, "harness-dev/private-overlay/overlay.json", "{}\n");
    for (const c of HARNESS_ONLY) put(tgt, c, `${c} v2\n`);
    run(src, tgt, "godot");
    assert.deepEqual(listed(tgt), CMDS);
  });
});
