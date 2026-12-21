// The local tool list without a server (MCP & tokens plan E7, Task M2.1): for each config shape
// listLocalTools gives exactly the definitions the server's own registry lists in process for the
// local groups (pd, chat, studio, art); the order is deterministic; no handler is carried or run;
// nothing is spawned.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { LOCAL_GROUPS } from "../lib/pd-tool-names.mjs";
import { startServer } from "./server.mjs";
import { inProcessWorkerFactory } from "./studio-app.mjs";
import { ignoredStoreDeps, makeProject, rpcPipes } from "./studio-testkit.mjs";
import { listLocalTools } from "./tool-list.mjs";

const SHAPES = {
  "godot/full": { engine: "godot" },
  "unity/full": { engine: "unity" },
  web: { engine: "web" },
  art: { installProfile: "art" },
};

async function serverLocalTools(config, { git = false } = {}) {
  const root = makeProject({ git });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(config));
  const pipes = rpcPipes();
  const srv = await startServer({
    root,
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    godot: false,
    hosted: false,
    studio: { spawnWorker: inProcessWorkerFactory({ storeDeps: ignoredStoreDeps }) },
  });
  try {
    await pipes.init();
    const { tools } = (await pipes.call("tools/list", {})).result;
    return tools.filter((t) => LOCAL_GROUPS.includes(t.name.split("_")[0]));
  } finally {
    pipes.input.end();
    await srv.done;
  }
}

for (const [shape, config] of Object.entries(SHAPES)) {
  test(`${shape}: the list equals the server's in-process local listing`, async () => {
    const live = await serverLocalTools(config);
    const listed = listLocalTools(config, { git: false });
    assert.ok(listed.length > 0, "no tools listed");
    assert.deepEqual(
      listed.map((t) => t.name),
      live.map((t) => t.name),
    );
    assert.deepEqual(listed, live, "definitions differ from the server's tools/list");
  });
}

test("a git project lists the same names; write tools then require workdir, as the server does", async () => {
  const live = await serverLocalTools(SHAPES["godot/full"], { git: true });
  assert.deepEqual(listLocalTools(SHAPES["godot/full"]), live);
});

test("order is deterministic and sorted by name; definitions are plain data (no handler)", () => {
  const a = listLocalTools(SHAPES["godot/full"]);
  const b = listLocalTools(SHAPES["godot/full"]);
  assert.deepEqual(a, b);
  const names = a.map((t) => t.name);
  assert.deepEqual(names, [...names].sort());
  for (const t of a) {
    assert.equal(t.handler, undefined, `${t.name} carries a handler`);
    assert.deepEqual(JSON.parse(JSON.stringify(t)), t, `${t.name} is not plain data`);
  }
});

test("listing spawns nothing", () => {
  const cp = createRequire(import.meta.url)("node:child_process");
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = Object.fromEntries(names.map((k) => [k, cp[k]]));
  const seen = [];
  for (const k of names)
    cp[k] = (...args) => {
      seen.push(k);
      return saved[k](...args);
    };
  syncBuiltinESMExports();
  try {
    for (const config of Object.values(SHAPES)) listLocalTools(config);
  } finally {
    Object.assign(cp, saved);
    syncBuiltinESMExports();
  }
  assert.deepEqual(seen, []);
});
