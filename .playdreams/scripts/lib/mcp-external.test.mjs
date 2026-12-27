// @policy-test skip: ^(install\(\)|seedExternal)
// The project-owned external tree: how an active .mcp.json entry is classified, the fresh-install
// seed (shipped, yet never written over a project's own tree — not even by --adopt-all), and the
// composed config launching every external server through the one resolver.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { install } from "../install-into.mjs";
import { composeMcp } from "../mcp-build.mjs";
import { activeTree, EXTERNAL_DIR } from "./local-pkg.mjs";
import {
  classifyMcpEntries,
  EXTERNAL,
  LEGACY_ENTRIES,
  pkgArgIndex,
  seedExternal,
  writeJson,
} from "./mcp-external.mjs";
import { smallSource } from "./prepared-project-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p) => JSON.parse(readFileSync(p, "utf8"));

test("classifyMcpEntries: legacy stock, adopted --pkg, customized (incl. legacy-tree use), absent", () => {
  const legacy = Object.fromEntries(
    Object.entries(LEGACY_ENTRIES).map(([k, v]) => [k, { command: "node", ...v }]),
  );
  let c = classifyMcpEntries({ mcpServers: legacy });
  assert.deepEqual(
    Object.values(c).map((x) => x.kind),
    ["legacy", "legacy", "legacy"],
  );
  const custom = structuredClone(legacy);
  custom.gopeak.env = { GOPEAK_TOOL_PROFILE: "full" };
  delete custom["framelink-figma"];
  custom.context7 = {
    command: "node",
    args: [".playdreams/scripts/mcp-env-launch.mjs", "--pkg", "@upstash/context7-mcp:context7-mcp"],
  };
  c = classifyMcpEntries({ mcpServers: custom });
  assert.equal(c.context7.kind, "adopted");
  assert.equal(c["framelink-figma"].kind, "absent");
  assert.equal(c.gopeak.kind, "customized");
  assert.equal(c.gopeak.usesLegacyTree, true);
  assert.equal(pkgArgIndex(["--pkg", "gopeak:gopeak"], "gopeak"), 0);
  assert.equal(pkgArgIndex(["--pkg", "gopeak-fork"], "gopeak"), -1);
});

test("the composed .mcp.json launches every external server through mcp-env-launch --pkg (no npx)", () => {
  const base = read(join(REPO, ".playdreams/mcp-base.json"));
  for (const engine of ["godot", "unity", "web"]) {
    const cfg = composeMcp(base, read(join(REPO, ".playdreams/engines", engine, "mcp.json")));
    for (const [server, c] of Object.entries(classifyMcpEntries(cfg)))
      assert.ok(["adopted", "absent"].includes(c.kind), `${engine}/${server}: ${c.kind}`);
    const launches = Object.values(cfg.mcpServers).map((e) => [e.command, ...(e.args ?? [])]);
    assert.ok(!JSON.stringify(launches).includes("npx"), `${engine}: no npx`);
    for (const { pkg } of EXTERNAL)
      assert.ok(
        !JSON.stringify(launches).includes(`mcp-servers/node_modules/${pkg}/`),
        `${engine}: ${pkg}`,
      );
  }
});

test("the shipped seed tree is versionless (identities only), outside the managed files", () => {
  assert.deepEqual(read(join(REPO, EXTERNAL_DIR, "package.json")).dependencies, {});
  const m = read(join(REPO, ".playdreams/template-manifest.json")).managed;
  const listed = [...m.files, ...m.directories].filter((p) => p.startsWith(EXTERNAL_DIR));
  assert.deepEqual(listed, [], "harness updates must never write the project's tree");
  const ms = read(join(REPO, ".playdreams/mcp-servers/package.json")).dependencies;
  for (const { pkg } of EXTERNAL) assert.equal(ms[pkg], undefined, `${pkg} left mcp-servers`);
});

test("seedExternal seeds only a project that has no tree, and activeTree stays inside it", () => {
  const src = makeTempDir("mcp-ext-src-");
  const dst = makeTempDir("mcp-ext-dst-");
  writeJson(nodeFs, join(src, EXTERNAL_DIR, "package.json"), { dependencies: { gopeak: "2.3.8" } });
  writeFileSync(join(src, EXTERNAL_DIR, "package-lock.json"), "{}\n");
  assert.deepEqual(
    seedExternal({ sourceRoot: src, targetRoot: dst }),
    [`${EXTERNAL_DIR}/package.json`, `${EXTERNAL_DIR}/active.json`],
    "no lockfile ships: the project records what it resolved to",
  );
  assert.ok(!existsSync(join(dst, EXTERNAL_DIR, "package-lock.json")));
  writeJson(nodeFs, join(dst, EXTERNAL_DIR, "package.json"), { dependencies: { gopeak: "2.3.5" } });
  assert.deepEqual(seedExternal({ sourceRoot: src, targetRoot: dst }), []);
  assert.equal(read(join(dst, EXTERNAL_DIR, "package.json")).dependencies.gopeak, "2.3.5");
  assert.equal(activeTree(dst), join(dst, EXTERNAL_DIR));
  writeJson(nodeFs, join(dst, EXTERNAL_DIR, "active.json"), { tree: "../.." });
  assert.equal(activeTree(dst), join(dst, EXTERNAL_DIR), "an escaping pointer is refused");
});

test("install(): a fresh project gets the seed; a re-install, even --adopt-all, never rewrites it", () => {
  const tmp = makeTempDir("mcp-ext-install-");
  try {
    const opts = { sourceRoot: smallSource(), targetRoot: tmp, includeCodeTemplates: false };
    const first = install(opts);
    assert.ok(first.mcpExternal.seeded.includes(`${EXTERNAL_DIR}/package.json`));
    assert.equal(first.mcpExternal.state, "none", "nothing to migrate on a fresh install");
    const p = join(tmp, EXTERNAL_DIR, "package.json");
    const mine = read(p);
    mine.dependencies.gopeak = "2.3.0";
    writeJson(nodeFs, p, mine);
    const again = install({ ...opts, force: true });
    assert.deepEqual(again.mcpExternal.seeded, []);
    assert.equal(read(p).dependencies.gopeak, "2.3.0", "the user's choice survives --adopt-all");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
