// The install health check (plan E1/E2): a resolved install is ok, broken, unsafe or unverifiable,
// decided by file reads alone. Fixture trees in temp dirs — never the real mcp-external tree.
import assert from "node:assert/strict";
import cp from "node:child_process";
import { rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { TOOLS } from "../tool-registry.mjs";
import { resolveInstalled } from "./local-pkg.mjs";
import { lookupDirs, missingDeps } from "./pkg-closure.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { toolHealth } from "./tool-health.mjs";
import {
  BOX,
  brokenBoxTree,
  countingFs,
  depAt,
  globalShimEnv,
  hoistedTree,
  nestedTree,
  pkgAt,
} from "./tool-health-fixtures.mjs";

const NO_PATH = { PATH: "" };
const health = (root, id, opts = {}) => {
  const t = TOOLS[id];
  const { hit } = resolveInstalled(t.pkg, t.bin, { root, env: opts.env ?? NO_PATH });
  return { hit, ...toolHealth(t, hit, opts) };
};
const IDS = ["context7", "gopeak", "figma-developer-mcp"];

test("a nested closure (each tool's deps under its own package dir) is ok", () => {
  const root = makeTempDir("health-nested-");
  nestedTree(join(root, ".playdreams", "mcp-external"));
  for (const id of IDS) assert.equal(health(root, id).status, "ok", id);
});

test("a hoisted tree (deps at the tree root) is ok", () => {
  const root = makeTempDir("health-hoisted-");
  hoistedTree(root);
  for (const id of IDS) {
    const h = health(root, id);
    assert.equal(h.hit.from, "mcp-external");
    assert.deepEqual([h.status, h.reasons, h.fix], ["ok", [], ""], id);
  }
});

test("the three shapes of this box are broken, naming exactly the missing packages", () => {
  const root = makeTempDir("health-box-");
  brokenBoxTree(root, { gopeak: "2.4.1" });
  for (const id of IDS) {
    const h = health(root, id);
    assert.equal(h.status, "broken", id);
    assert.deepEqual(h.missing, [...BOX[id].missing].sort(), id);
    assert.match(h.reasons[0], new RegExp(`install broken \\(missing ${BOX[id].missing[0]}`));
    assert.match(h.fix, /tool-currency\.mjs install/);
  }
});

test("a scoped dependency dir without a package.json counts as missing", () => {
  const root = makeTempDir("health-scoped-");
  const tree = hoistedTree(root);
  rmSync(join(tree, "node_modules", "@modelcontextprotocol", "sdk", "package.json"));
  assert.deepEqual(health(root, "gopeak").missing, ["@modelcontextprotocol/sdk"]);
});

test("a missing extraDeps entry (ws) is broken", () => {
  const root = makeTempDir("health-ws-");
  const tree = hoistedTree(root);
  rmSync(join(tree, "node_modules", "ws"), { recursive: true });
  const h = health(root, "gopeak");
  assert.equal(h.status, "broken");
  assert.deepEqual(h.missing, ["ws"]);
});

test("the old mcp-servers fallback tree is checked against its own root", () => {
  const root = makeTempDir("health-legacy-");
  const ext = join(root, ".playdreams", "mcp-external", "node_modules");
  const old = join(root, ".playdreams", "mcp-servers", "node_modules");
  pkgAt(join(old, "gopeak"), {
    name: "gopeak",
    version: "2.4.1",
    deps: ["@modelcontextprotocol/sdk"],
  });
  depAt(old, "ws");
  // The dependency exists only in the OTHER tree: that does not satisfy the legacy copy.
  depAt(ext, "@modelcontextprotocol/sdk");
  let h = health(root, "gopeak");
  assert.equal(h.hit.from, "legacy");
  assert.deepEqual([h.status, h.missing], ["broken", ["@modelcontextprotocol/sdk"]]);
  depAt(old, "@modelcontextprotocol/sdk");
  h = health(root, "gopeak");
  assert.equal(h.status, "ok");
});

test("a global install with hoisted dependencies is ok; missing ones are broken", () => {
  const root = makeTempDir("health-global-proj-");
  const prefix = makeTempDir("health-global-");
  const nm = join(prefix, "node_modules");
  pkgAt(join(nm, "gopeak"), {
    name: "gopeak",
    version: "2.4.1",
    deps: ["@modelcontextprotocol/sdk"],
  });
  depAt(nm, "ws");
  const env = globalShimEnv(prefix, "gopeak", "node_modules/gopeak/cli.js");
  let h = health(root, "gopeak", { env });
  assert.equal(h.hit.from, "global");
  assert.deepEqual([h.status, h.missing], ["broken", ["@modelcontextprotocol/sdk"]]);
  depAt(nm, "@modelcontextprotocol/sdk");
  h = health(root, "gopeak", { env });
  assert.equal(h.status, "ok");
});

test("a PATH command is unverifiable, never broken", () => {
  const h = toolHealth(TOOLS.gopeak, { pkg: "gopeak", version: null, from: "path", command: "x" });
  assert.equal(h.status, "unverifiable");
  assert.match(h.reasons[0], /PATH command/);
});

test("2.3.8 against the 2.4.1 security floor is unsafe (and still names what is missing)", () => {
  const root = makeTempDir("health-unsafe-");
  brokenBoxTree(root);
  const h = health(root, "gopeak");
  assert.equal(h.status, "unsafe");
  assert.match(
    h.reasons[0],
    /gopeak 2\.3\.8 is below the security floor 2\.4\.1, GHSA-v24g-v3px-jxv7/,
  );
  assert.match(h.reasons[1], /missing @modelcontextprotocol\/sdk/);
  assert.match(h.fix, /installs gopeak 2\.4\.1 or newer/);
  // Healthy dependencies do not make an old version safe.
  const root2 = makeTempDir("health-unsafe2-");
  hoistedTree(root2, { gopeak: "2.3.8" });
  assert.equal(health(root2, "gopeak").status, "unsafe");
});

test("an unknown version against a floor is unverifiable; an unreadable package.json too", () => {
  const root = makeTempDir("health-unknown-");
  const tree = hoistedTree(root);
  const dir = join(tree, "node_modules", "gopeak");
  const h = toolHealth(TOOLS.gopeak, { pkg: "gopeak", version: "next", from: "global", dir });
  assert.equal(h.status, "unverifiable");
  assert.match(h.reasons[0], /version unknown/);
  const gone = toolHealth(TOOLS.gopeak, { pkg: "gopeak", version: "2.4.1", dir: join(root, "x") });
  assert.equal(gone.status, "unverifiable");
  assert.match(gone.reasons[0], /package\.json unreadable/);
});

test("reads are bounded: one package.json, one existence check per dependency and level", () => {
  const root = makeTempDir("health-bounded-");
  const tree = brokenBoxTree(root, { gopeak: "2.4.1" });
  const dir = join(tree, "node_modules", "gopeak");
  const levels = lookupDirs(dir, tree);
  assert.deepEqual(levels, [join(dir, "node_modules"), join(tree, "node_modules")]);
  const fs = countingFs();
  const h = toolHealth(
    TOOLS.gopeak,
    { pkg: "gopeak", version: "2.4.1", from: "mcp-external", dir },
    { fs },
  );
  assert.equal(h.status, "broken");
  assert.equal(fs.counts.readFileSync, 1);
  // sdk: missing (2 levels checked); ws: found at the tree root (2 levels).
  assert.equal(fs.counts.existsSync, 4);
});

test("a package outside stopAt searches only its own node_modules", () => {
  const a = makeTempDir("health-out-");
  assert.deepEqual(lookupDirs(join(a, "pkg"), makeTempDir("health-else-")), [
    join(a, "pkg", "node_modules"),
  ]);
  assert.throws(() => missingDeps(join(a, "none")), /ENOENT/);
});

test("no spawn: the health check never starts a process", () => {
  const root = makeTempDir("health-nospawn-");
  brokenBoxTree(root);
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = Object.fromEntries(names.map((n) => [n, cp[n]]));
  for (const n of names)
    cp[n] = () => {
      throw new Error(`spawned via ${n}`);
    };
  syncBuiltinESMExports();
  try {
    for (const id of IDS) assert.notEqual(health(root, id).status, "ok");
  } finally {
    Object.assign(cp, saved);
    syncBuiltinESMExports();
  }
});
