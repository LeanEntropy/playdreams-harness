// mcp-env-launch --pkg: the server is the package's own bin, resolved in the project-owned
// mcp-external tree and run as `process.execPath <entry>`; the old mcp-servers copy is a labelled
// fallback; a start from mcp-external is recorded (what lets the migration finish). --map injection
// and the secret scrub are unchanged (mcp-env-launch.test.mjs).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLaunch } from "./lib/mcp-external.mjs";
import { writeNpmShim } from "./lib/npm-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { launch, parseArgs } from "./mcp-env-launch.mjs";

function pkg(root, tree, name, version, bins) {
  const d = join(root, tree, "node_modules", ...name.split("/"));
  mkdirSync(join(d, "dist"), { recursive: true });
  writeFileSync(join(d, "dist", "cli.js"), "");
  writeFileSync(join(d, "package.json"), JSON.stringify({ name, version, bin: bins }));
  return join(d, "dist", "cli.js");
}
const spy = () => {
  const calls = [];
  const fn = (command, args, opts) => {
    calls.push({ command, args, opts });
    return Object.assign(new EventEmitter(), { kill() {} });
  };
  return { calls, fn };
};
const sink = () => {
  const out = [];
  return { out, write: (s) => out.push(String(s)) };
};

test("parseArgs: --pkg <pkg>[:<bin>] with --map; everything after -- is the server's args", () => {
  const p = parseArgs(["--pkg", "figma-developer-mcp", "--map", "A=B", "--", "--stdio"]);
  assert.deepEqual(
    [p.pkg, p.bin, p.args, p.maps],
    ["figma-developer-mcp", null, ["--stdio"], [{ dest: "A", src: "B" }]],
  );
  const s = parseArgs(["--pkg", "@upstash/context7-mcp:context7-mcp"]);
  assert.deepEqual([s.pkg, s.bin, s.args], ["@upstash/context7-mcp", "context7-mcp", []]);
  assert.throws(() => parseArgs(["--pkg"]), /--pkg needs/);
  assert.throws(() => parseArgs(["--pkg", "--map"]), /--pkg needs/);
});

test("--pkg launches process.execPath <entry> from the ACTIVE mcp-external tree and records the start", () => {
  const root = makeTempDir("launch-pkg-");
  pkg(root, ".playdreams/mcp-servers", "gopeak", "2.3.5", { gopeak: "dist/cli.js" });
  // At the security floor with its extraDeps (ws): a healthy install (below it the launcher refuses).
  const entry = pkg(root, ".playdreams/mcp-external/trees/t1", "gopeak", "2.4.1", {
    gopeak: "dist/cli.js",
    "godot-mcp": "dist/cli.js",
  });
  pkg(root, ".playdreams/mcp-external/trees/t1", "ws", "8.18.3", {});
  writeFileSync(
    join(root, ".playdreams/mcp-external/active.json"),
    JSON.stringify({ tree: "trees/t1" }),
  );
  const s = spy();
  const err = sink();
  launch({
    argv: ["--pkg", "gopeak:gopeak", "--", "--x"],
    root,
    osEnv: { PATH: "" },
    spawnFn: s.fn,
    stderr: err,
  });
  assert.equal(s.calls[0].command, process.execPath, "never a PATH shim");
  assert.deepEqual(s.calls[0].args, [realpathSync.native(entry), "--x"]);
  assert.deepEqual(err.out, [], "nothing on stderr for the normal path (stdout is JSON-RPC)");
  const rec = readLaunch(root, "gopeak");
  assert.deepEqual([rec.from, rec.version], ["mcp-external", "2.4.1"]);
});

test("--pkg with ONLY a global install: launches its validated realpath entry, records from: global", () => {
  const root = makeTempDir("launch-pkg-global-");
  const bin = makeTempDir("launch-pkg-glob-bin-");
  writeNpmShim(bin, "context7-mcp", "node_modules/@upstash/context7-mcp/dist/cli.js");
  const entry = pkg(bin, ".", "@upstash/context7-mcp", "4.5.0", { "context7-mcp": "dist/cli.js" });
  const osEnv = process.platform === "win32" ? { PATH: bin, PATHEXT: ".CMD" } : { PATH: bin };
  const s = spy();
  const err = sink();
  const writes = [];
  const realWrite = process.stdout.write;
  process.stdout.write = (c) => {
    writes.push(String(c));
    return true;
  };
  try {
    launch({
      argv: ["--pkg", "@upstash/context7-mcp:context7-mcp"],
      root,
      osEnv,
      spawnFn: s.fn,
      stderr: err,
    });
  } finally {
    process.stdout.write = realWrite;
  }
  assert.equal(s.calls[0].command, process.execPath, "never the shim");
  assert.deepEqual(s.calls[0].args, [realpathSync.native(entry)], "the validated realpath");
  assert.deepEqual(writes, [], "stdout is the JSON-RPC channel: nothing written");
  assert.match(err.out.join(""), /using the global install/);
  assert.deepEqual(
    [
      readLaunch(root, "@upstash/context7-mcp").from,
      readLaunch(root, "@upstash/context7-mcp").version,
    ],
    ["global", "4.5.0"],
  );
  assert.ok(!existsSync(join(root, ".playdreams/mcp-external/node_modules")), "nothing installed");
});

test("--pkg falls back to the old mcp-servers copy, LABELLED on stderr; missing everywhere fails loudly", () => {
  const root = makeTempDir("launch-pkg-legacy-");
  const old = pkg(root, ".playdreams/mcp-servers", "figma-developer-mcp", "0.13.1", {
    "figma-developer-mcp": "dist/cli.js",
  });
  const s = spy();
  const err = sink();
  launch({
    argv: ["--pkg", "figma-developer-mcp", "--", "--stdio"],
    root,
    osEnv: {},
    spawnFn: s.fn,
    stderr: err,
  });
  assert.deepEqual(s.calls[0].args, [realpathSync.native(old), "--stdio"]);
  assert.match(err.out.join(""), /FALLBACK to the old \.playdreams\/mcp-servers copy/);
  assert.equal(readLaunch(root, "figma-developer-mcp").from, "legacy", "does not count for finish");
  assert.throws(
    () => launch({ argv: ["--pkg", "gopeak"], root, osEnv: {}, spawnFn: spy().fn, stderr: sink() }),
    /not installed \(not local, not global, not on PATH\) — run: node \.playdreams\/scripts\/tool-currency\.mjs install/,
  );
});
