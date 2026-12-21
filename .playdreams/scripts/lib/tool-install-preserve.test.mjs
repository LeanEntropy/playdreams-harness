// `tool-currency.mjs install` keeps every FOUND install exactly as it is (real npm offline, file:
// tarballs): a modified package and a version that differs from the lock survive a run that adds or
// prunes another tool, and no lifecycle script runs for anything but the tool being added. A fresh
// clone (package.json + lock, no node_modules) is restored, activated, and launches from the restore.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import nodeFs, { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { launch } from "../mcp-env-launch.mjs";
import { main } from "../tool-currency.mjs";
import { activeTree, pkgDir, resolveExternal } from "./local-pkg.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { tarballIntegrity, writeNpmShim } from "./npm-fixtures.mjs";
import { externalProject, npmWorld } from "./tool-apply-fixtures.mjs";

const C7 = "@upstash/context7-mcp";
const CLI = "unity-mcp-cli";
const NOW = Date.parse("2026-11-07T12:00:00Z");
const ago = (d) => new Date(NOW - d * 86_400_000).toISOString();
const WIN = process.platform === "win32";
let W;

const doc = (pkg, rows) => ({
  versions: Object.fromEntries(
    rows.map(([v]) => [v, { dist: { integrity: tarballIntegrity(W.tgz[`${pkg}@${v}`]) } }]),
  ),
  time: Object.fromEntries(rows.map(([v, d]) => [v, ago(d)])),
});
const fetchFn = async (url) => {
  const name = decodeURIComponent(url.split("/").pop());
  const d =
    name === CLI ? doc(CLI, [["1.8.0", 20]]) : name === C7 ? doc(C7, [["4.5.0", 30]]) : null;
  return d ? { ok: true, status: 200, json: async () => d } : { ok: false, status: 404 };
};
/** Global stand-ins for every tool but the ones under test. */
function env(tools) {
  const dir = join(W.T, `g${++W.n}`);
  for (const [pkg, bin] of tools) {
    const d = join(dir, "node_modules", ...pkg.split("/"));
    writeJson(nodeFs, join(d, "package.json"), {
      name: pkg,
      version: "9.0.0",
      bin: { [bin]: "cli.js" },
    });
    writeFileSync(join(d, "cli.js"), "");
    writeNpmShim(dir, bin, `node_modules/${pkg}/cli.js`);
  }
  // gopeak's extraDeps (ws) beside it: a healthy global install (lib/tool-health).
  writeJson(nodeFs, join(dir, "node_modules", "ws", "package.json"), { name: "ws" });
  return WIN ? { PATH: dir, PATHEXT: ".CMD" } : { PATH: dir };
}
const FIGMA = ["figma-developer-mcp", "figma-developer-mcp"];
const GOPEAK = ["gopeak", "gopeak"];
function project(cfg, deps) {
  const root = join(W.T, `p${++W.n}`);
  writeJson(nodeFs, join(root, ".playdreams/config.json"), cfg);
  const spec = Object.fromEntries(
    Object.entries(deps).map(([p, v]) => [p, W.specFor({ pkg: p, version: v })]),
  );
  externalProject(root, spec, W.npm);
  return root;
}
/** The user's own edit to an installed context7: a changed file and a version unlike the lock. */
function modify(root) {
  const d = pkgDir(activeTree(root), C7);
  appendFileSync(join(d, "cli.js"), "\n// mine\n");
  const pj = readJson(nodeFs, join(d, "package.json"));
  writeJson(nodeFs, join(d, "package.json"), { ...pj, version: "4.7.1" });
}
async function install(root, e) {
  const out = [];
  const code = await main(["install"], {
    root,
    print: (s) => out.push(s),
    now: NOW,
    fetchFn,
    applyOpts: { npm: W.npm, specFor: W.specFor, env: e, probe: async () => ({ ok: true }) },
  });
  return { code, text: out.join("\n") };
}
const assertKept = (root) => {
  const d = pkgDir(activeTree(root), C7);
  assert.match(readFileSync(join(d, "cli.js"), "utf8"), /\/\/ mine/, "the user's edit survives");
  assert.equal(
    resolveExternal(C7, null, { root }).version,
    "4.7.1",
    "the off-lock version survives",
  );
  assert.ok(!existsSync(W.marker), "no lifecycle script ran for the found package");
};

before(() => {
  W = npmWorld("tool-install-preserve-");
});

test("found + new: a modified, off-lock context7 is kept as-is while unity-mcp-cli is added", async () => {
  const root = project({ engine: "unity", gameDir: "Game" }, { [C7]: "4.7.0" });
  modify(root);
  rmSync(W.marker, { force: true }); // the fixture's own postinstall ran at setup
  const r = await install(root, env([FIGMA]));
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /context7: found local 4\.7\.1/);
  assert.match(r.text, /unity-mcp-cli: installed 1\.8\.0/);
  assertKept(root);
  assert.equal(resolveExternal(CLI, null, { root }).version, "1.8.0");
});

test("found + prune: a modified context7 is kept as-is while an unneeded tool is pruned", async () => {
  const root = project({ engine: "godot" }, { [C7]: "4.7.0", [CLI]: "0.72.1" });
  modify(root);
  rmSync(W.marker, { force: true });
  const r = await install(root, env([FIGMA, GOPEAK]));
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /pruned unity-mcp-cli: not needed/);
  assertKept(root);
  assert.equal(resolveExternal(CLI, null, { root }), null);
});

test("fresh clone: package.json + lock unchanged, no node_modules → restored, activated, launches", async () => {
  const root = project({}, { [C7]: "4.5.0" });
  const ext = join(root, ".playdreams/mcp-external");
  const before = [
    readFileSync(join(ext, "package.json")),
    readFileSync(join(ext, "package-lock.json")),
  ];
  rmSync(join(ext, "node_modules"), { recursive: true, force: true });
  const e = env([FIGMA]);
  const r = await install(root, e);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /context7: restored 4\.5\.0/);
  assert.deepEqual(
    [readFileSync(join(ext, "package.json")), readFileSync(join(ext, "package-lock.json"))],
    before,
    "the record itself is untouched; the restore lives in the activated tree",
  );
  assert.notEqual(activeTree(root), ext, "a restore with an unchanged manifest still activates");
  const calls = [];
  const spawnFn = (command, args) => {
    calls.push({ command, args });
    return Object.assign(new EventEmitter(), { kill() {} });
  };
  launch({
    argv: ["--pkg", `${C7}:context7-mcp`],
    root,
    osEnv: e,
    spawnFn,
    stderr: { write() {} },
  });
  assert.equal(calls[0].command, process.execPath);
  assert.ok(
    calls[0].args[0].startsWith(nodeFs.realpathSync.native(activeTree(root))),
    calls[0].args[0],
  );
});
