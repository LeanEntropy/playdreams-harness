// The mcp-external migration against REAL npm, offline: fixture packages packed with `npm pack`,
// installed only from local `file:` tarballs (lib/npm-fixtures.mjs pins the registry unreachable).
// Covers: older version + deliberate downgrade preserved, the unadopted .mcp.json keeps launching
// the old paths (also after `npm ci` in mcp-servers), finish only after adoption + a launcher start
// from mcp-external, an interrupted migration resumes, a repeat is a no-op, no node_modules migrates.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import nodeFs, { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { before, test } from "node:test";
import { launch } from "../mcp-env-launch.mjs";
import { spawnSync } from "./env-child.mjs";
import { resolveExternal } from "./local-pkg.mjs";
import { LEGACY_ENTRIES, writeJson } from "./mcp-external.mjs";
import { afterCopy, beforeCopy, finish, readJournal, snapshot } from "./mcp-external-migrate.mjs";
import { fileSpec, offlineRunner, packFixtures } from "./npm-fixtures.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const MS = ".playdreams/mcp-servers";
const EXT = ".playdreams/mcp-external";
let T; // shared fixture root: pkgs/, src/ (the harness source), base/ (a legacy project)
let tgz;
let npm;
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const ver = (root, pkg) => resolveExternal(pkg, null, { root })?.version ?? null;

before(() => {
  T = makeTempDir("mcp-ext-migrate-");
  // gopeak at its security floor (2.4.1) with ws, which its tarball needs but does not declare, in
  // its closure: launch health refuses anything less (tool-health-surfaces.test.mjs covers that).
  // npm pack names the ws tarball deterministically, so gopeak can depend on it by path.
  const wsTgz = resolve(T, "pkgs", "ws-8.18.3.tgz").replaceAll("\\", "/");
  tgz = packFixtures(T, [
    { name: "@upstash/context7-mcp", version: "3.2.3", bin: ["context7-mcp"] },
    { name: "ws", version: "8.18.3" },
    {
      name: "gopeak",
      version: "2.4.1",
      bin: ["gopeak", "godot-mcp"],
      dependencies: { ws: `file:${wsTgz}` },
    },
    { name: "figma-developer-mcp", version: "0.13.1" },
    { name: "unity-mcp-cli", version: "0.72.1" },
    { name: "fake-internal", version: "1.0.0" },
  ]);
  npm = offlineRunner(join(T, "npm-cache"));
  const at = (root, rel) => join(T, root, rel);
  const spec = (k, root, rel) => fileSpec(tgz[k], at(root, rel));
  // The harness source: mcp-servers WITHOUT the external packages, and the mcp-external seed.
  writeJson(nodeFs, at("src", `${MS}/package.json`), {
    name: "s",
    private: true,
    dependencies: { "fake-internal": spec("fake-internal@1.0.0", "src", MS) },
  });
  assert.ok(npm(["install", "--package-lock-only"], { cwd: at("src", MS) }).ok);
  writeJson(nodeFs, at("src", `${EXT}/package.json`), {
    name: "playdreams-mcp-external",
    private: true,
    dependencies: { "unity-mcp-cli": spec("unity-mcp-cli@0.72.1", "src", EXT) },
  });
  // A project installed before the split: the externals live in mcp-servers, gopeak OLDER than the
  // seed would be and figma a deliberate downgrade; .mcp.json launches the legacy paths.
  writeJson(nodeFs, at("base", `${MS}/package.json`), {
    name: "s",
    private: true,
    dependencies: {
      "fake-internal": spec("fake-internal@1.0.0", "base", MS),
      "@upstash/context7-mcp": spec("@upstash/context7-mcp@3.2.3", "base", MS),
      gopeak: spec("gopeak@2.4.1", "base", MS),
      "figma-developer-mcp": spec("figma-developer-mcp@0.13.1", "base", MS),
    },
  });
  assert.ok(npm(["install"], { cwd: at("base", MS) }).ok);
  const servers = Object.fromEntries(
    Object.entries(LEGACY_ENTRIES).map(([k, v]) => [k, { type: "stdio", command: "node", ...v }]),
  );
  writeJson(nodeFs, at("base", ".mcp.json"), { mcpServers: servers });
});

let n = 0;
function project({ nodeModules = true } = {}) {
  const root = join(T, `proj${++n}`);
  cpSync(join(T, "base"), root, { recursive: true });
  if (!nodeModules) rmSync(join(root, MS, "node_modules"), { recursive: true, force: true });
  return root;
}
// What install() does between the two hooks: copy the shipped mcp-servers package.json + lock.
const copyShipped = (root) => {
  for (const f of ["package.json", "package-lock.json"])
    cpSync(join(T, "src", MS, f), join(root, MS, f));
};
const fakeSpawn = () => Object.assign(new EventEmitter(), { kill() {} });
const startFromExternal = (root, pkgBin) =>
  launch({ argv: ["--pkg", pkgBin], root, spawnFn: fakeSpawn, stderr: { write() {} } });
const adoptedMcp = (root) => {
  const pkg = (p, extra = []) => ({
    type: "stdio",
    command: "node",
    args: [".playdreams/scripts/mcp-env-launch.mjs", "--pkg", p, ...extra],
  });
  writeJson(nodeFs, join(root, ".mcp.json"), {
    mcpServers: {
      context7: pkg("@upstash/context7-mcp:context7-mcp"),
      "framelink-figma": pkg("figma-developer-mcp", ["--", "--stdio"]),
      gopeak: { ...pkg("gopeak:gopeak"), env: { GOPEAK_TOOL_PROFILE: "compact" } },
    },
  });
};

test("migration keeps the project's versions; old paths launch, even after npm ci; finish waits for adoption + a start", () => {
  const root = project();
  const mcpBefore = readFileSync(join(root, ".mcp.json"), "utf8");
  const j = beforeCopy({ root, sourceRoot: join(T, "src"), npm });
  assert.equal(j.state, "validated", j.pendingReason);
  assert.equal(ver(root, "gopeak"), "2.4.1", "an older installed version is preserved");
  assert.equal(ver(root, "figma-developer-mcp"), "0.13.1", "a deliberate downgrade is preserved");
  assert.equal(ver(root, "@upstash/context7-mcp"), "3.2.3");
  assert.equal(
    ver(root, "unity-mcp-cli"),
    null,
    "not in the old tree: never seeded from a shipped pin",
  );
  copyShipped(root);
  assert.deepEqual(afterCopy({ root }).conflicts, []);
  assert.equal(readFileSync(join(root, ".mcp.json"), "utf8"), mcpBefore, ".mcp.json untouched");
  rmSync(join(root, MS, "node_modules"), { recursive: true, force: true });
  const ci = npm(["ci"], { cwd: join(root, MS) });
  assert.ok(ci.ok, `npm ci in mcp-servers works on the bridged lock: ${ci.output}`);
  const old = spawnSync(process.execPath, [join(root, MS, "node_modules/gopeak/cli.js")], {
    encoding: "utf8",
  });
  assert.equal(old.stdout.trim(), "gopeak 2.4.1", "the legacy launch path still starts");

  let f = finish({ root, npm });
  assert.equal(f.ok, false);
  assert.match(f.waiting.join("\n"), /still launches it from .playdreams\/mcp-servers/);
  adoptedMcp(root);
  f = finish({ root, npm });
  assert.equal(f.ok, false, "adopted but never started from mcp-external");
  assert.match(f.waiting.join("\n"), /no start from .playdreams\/mcp-external/);
  for (const p of ["@upstash/context7-mcp:context7-mcp", "figma-developer-mcp", "gopeak:gopeak"])
    startFromExternal(root, p);
  f = finish({ root, npm });
  assert.equal(f.ok, true, JSON.stringify(f));
  const deps = read(join(root, MS, "package.json")).dependencies;
  assert.deepEqual(Object.keys(deps), ["fake-internal"], "legacy deps dropped");
  assert.ok(!existsSync(join(root, MS, "node_modules/gopeak")), "pruned from mcp-servers");
  assert.equal(ver(root, "gopeak"), "2.4.1", "mcp-external untouched by finish");
  const calls = npm.calls.length;
  const again = beforeCopy({ root, sourceRoot: join(T, "src"), npm });
  assert.equal(again.noop, true);
  assert.equal(npm.calls.length, calls, "a repeat migration spawns nothing");
});

test("customized .mcp.json entries are never rewritten, are reported, and keep their legacy dep", () => {
  const root = project();
  assert.equal(beforeCopy({ root, sourceRoot: join(T, "src"), npm }).state, "validated");
  copyShipped(root);
  afterCopy({ root });
  adoptedMcp(root);
  const cfg = read(join(root, ".mcp.json"));
  cfg.mcpServers.context7 = {
    command: "node",
    args: [`${MS}/node_modules/@upstash/context7-mcp/cli.js`, "--my-flag"],
  };
  writeJson(nodeFs, join(root, ".mcp.json"), cfg);
  const mine = readFileSync(join(root, ".mcp.json"), "utf8");
  startFromExternal(root, "figma-developer-mcp");
  startFromExternal(root, "gopeak:gopeak");
  const f = finish({ root, npm });
  assert.equal(f.ok, true, JSON.stringify(f));
  assert.deepEqual(f.customized, ["context7"]);
  assert.deepEqual(f.retained, ["@upstash/context7-mcp"]);
  assert.equal(readFileSync(join(root, ".mcp.json"), "utf8"), mine, "customized config untouched");
  const deps = read(join(root, MS, "package.json")).dependencies;
  assert.ok(deps["@upstash/context7-mcp"], "the customized server's package stays bridged");
  assert.equal(deps.gopeak, undefined);
});

test("an interrupted migration resumes from its journal snapshot; a repeat is a no-op", () => {
  const root = project();
  const crash = (args) => {
    if (args[0] === "install") throw new Error("killed mid-install");
    return npm(args);
  };
  assert.throws(() => beforeCopy({ root, sourceRoot: join(T, "src"), npm: crash }), /killed/);
  assert.equal(readJournal(root).state, "installing");
  copyShipped(root); // the copy went ahead: mcp-servers no longer declares the externals
  rmSync(join(root, MS, "node_modules"), { recursive: true, force: true });
  const j = beforeCopy({ root, sourceRoot: join(T, "src"), npm });
  assert.equal(j.state, "validated", j.pendingReason);
  assert.equal(ver(root, "figma-developer-mcp"), "0.13.1", "the snapshot came from the journal");
  const calls = npm.calls.length;
  assert.equal(beforeCopy({ root, sourceRoot: join(T, "src"), npm }).state, "validated");
  assert.equal(npm.calls.length, calls, "validated + still valid: no reinstall");
});

test("a project with nothing to move gets no folder", () => {
  const root = makeTempDir("mcp-ext-none-");
  assert.deepEqual(beforeCopy({ root, sourceRoot: join(T, "src"), npm }), { state: "none" });
  assert.deepEqual(readdirSync(root), []);
});

test("a project with no node_modules migrates from its declared specs", () => {
  const root = project({ nodeModules: false });
  const j = beforeCopy({ root, sourceRoot: join(T, "src"), npm });
  assert.equal(j.state, "validated", j.pendingReason);
  assert.equal(j.snapshot.gopeak.installed, null);
  assert.equal(ver(root, "gopeak"), "2.4.1");
});

test("offline: the migration stays pending and nothing else changes; the bridge still holds", () => {
  const root = project();
  const pjBefore = readFileSync(join(root, MS, "package.json"), "utf8");
  const offline = () => ({ ok: false, output: "npm ERR! network ENOTFOUND registry" });
  const j = beforeCopy({ root, sourceRoot: join(T, "src"), npm: offline });
  assert.equal(j.state, "pending");
  assert.match(j.pendingReason, /ENOTFOUND/);
  assert.equal(readFileSync(join(root, MS, "package.json"), "utf8"), pjBefore);
  assert.ok(!existsSync(join(root, EXT, "active.json")), "nothing activated");
  copyShipped(root);
  afterCopy({ root });
  assert.ok(read(join(root, MS, "package.json")).dependencies.gopeak, "old paths kept alive");
  assert.equal(finish({ root, npm }).ok, false, "a pending migration never finishes");
});

test("snapshot (registry specs): installed > locked > declared; no seed, no global seeding", () => {
  const root = makeTempDir("mcp-ext-snap-");
  writeJson(nodeFs, join(root, MS, "package.json"), {
    dependencies: {
      gopeak: "^2.3.0",
      "figma-developer-mcp": "^0.13.0",
      "@upstash/context7-mcp": "^3",
    },
  });
  writeJson(nodeFs, join(root, MS, "node_modules/gopeak/package.json"), { version: "2.3.5" });
  writeJson(nodeFs, join(root, MS, "package-lock.json"), {
    packages: { "node_modules/figma-developer-mcp": { version: "0.13.1" } },
  });
  const src = makeTempDir("mcp-ext-snap-src-");
  writeJson(nodeFs, join(src, EXT, "package.json"), {
    dependencies: { "unity-mcp-cli": "0.72.1" },
  });
  // A global unity-mcp-cli the refresh job saw stays global: never copied into the tree.
  writeJson(nodeFs, join(root, ".playdreams/var/state/tool-cli-versions.json"), {
    tools: { "unity-mcp-cli": { found: true, version: "0.72.1", from: "global" } },
  });
  const s = snapshot(root, src);
  assert.deepEqual(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, [v.spec, v.source]])), {
    "@upstash/context7-mcp": ["^3", "declared"],
    "figma-developer-mcp": ["0.13.1", "locked"],
    gopeak: ["2.3.5", "installed"],
  });
  assert.equal(s.gopeak.bridgeSpec, "^2.3.0");
});
