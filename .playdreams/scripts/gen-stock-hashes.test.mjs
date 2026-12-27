// @policy-test
// The stock-hash manifest is the thing most likely to rot: it must be regenerated on every
// commit that touches an in-scope file, and NOTHING invoked gen-seed-hashes.mjs — not CI, not a
// release script — which is why nobody noticed it was unwired. Under fail-closed a rotted
// manifest is actively harmful: untouched stock classifies as customized, every update floods
// with sidecars, and consumers learn to ignore the mechanism.
//
// So the enforcement is a TEST that fails on the same commit that breaks it, with a one-command
// fix. The CI step (gen-stock-hashes.mjs --check) is the good error message; this is the guard.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildStockHashMap,
  checkStockHashes,
  main,
  mergeStockHashes,
  shippedBackupPaths,
  shippedCleanupPaths,
  shippedHashKeyPaths,
  shippedInScopePaths,
} from "./gen-stock-hashes.mjs";
import { hashContent, inManagedHashScope, STOCK_HASHES_PATH } from "./install-into.mjs";
import { hashManaged } from "./lib/managed-hash.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const isHarnessRepo = existsSync(join(REPO_ROOT, "harness-dev"));
const committed = () => JSON.parse(readFileSync(join(REPO_ROOT, STOCK_HASHES_PATH), "utf8"));

test("every shipped in-scope path has a key (completeness)", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — no harness git history");
  const map = committed();
  const missing = shippedInScopePaths({ root: REPO_ROOT }).filter((p) => !map[p]);
  assert.deepEqual(
    missing,
    [],
    // Under fail-closed a keyless in-scope file is preserved + warned FOREVER.
    `missing from ${STOCK_HASHES_PATH} — run: node .playdreams/scripts/gen-stock-hashes.mjs`,
  );
});

test("every key's CURRENT working-tree hash is present (currency)", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const map = committed();
  const stale = [];
  for (const rel of Object.keys(map)) {
    const abs = join(REPO_ROOT, rel);
    if (!existsSync(abs)) continue;
    if (!map[rel].includes(hashManaged(rel, readFileSync(abs)))) stale.push(rel);
  }
  // This is the assertion that fires on the same commit that edits an in-scope file.
  assert.deepEqual(stale, [], "stale — run: node .playdreams/scripts/gen-stock-hashes.mjs");
});

test("no key names a path this release no longer ships (no strays)", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  // The key set is the managed scope PLUS the cleanup-only engine-owned paths.
  const shipped = new Set(shippedHashKeyPaths({ root: REPO_ROOT }));
  const strays = Object.keys(committed()).filter((p) => !shipped.has(p));
  assert.deepEqual(
    strays,
    [],
    "dead weight, and a sign the generator ran against a different scope",
  );
});

test("stock-hashes.json ships — it is in the manifest's managed.files", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  // The easiest thing in this whole feature to forget. install()'s load is a try/catch that
  // fails open to "copy as before", so omitting this line ships a harness whose protection is
  // simply absent, with no error at authoring time and no error at the consumer.
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, ".playdreams", "template-manifest.json"), "utf8"),
  );
  assert.ok(manifest.managed.files.includes(STOCK_HASHES_PATH));
  assert.ok(
    manifest.managed.files.includes(".playdreams/scripts/gen-stock-hashes.mjs"),
    "and the generator ships, so a project can regenerate after a fork",
  );
});

test("checkStockHashes fails on a LOST hash but tolerates an extra one", () => {
  const regenerated = { "a.mjs": ["h1", "h2"] };
  assert.deepEqual(checkStockHashes({ "a.mjs": ["h1", "h2"] }, regenerated), []);

  // Losing a historical hash breaks migration for every project sitting on that version —
  // it loses its stale-stock match and gets a false "customized". That must fail.
  assert.equal(checkStockHashes({ "a.mjs": ["h1"] }, regenerated).length, 1);
  assert.match(checkStockHashes({}, regenerated)[0], /missing key: a\.mjs/);

  // An EXTRA committed hash is harmless — it simply never matches anything — and a squash or
  // rebase legitimately drops blobs from git log. Never fail on extra; the asymmetry is the point.
  assert.deepEqual(checkStockHashes({ "a.mjs": ["h1", "h2", "h-old"] }, regenerated), []);

  // A key for a path that is no longer shipped is dead weight and worth reporting.
  assert.match(
    checkStockHashes({ "a.mjs": ["h1", "h2"], "gone.mjs": ["h9"] }, regenerated)[0],
    /stray key/,
  );
});

test("buildStockHashMap hashes each unique blob once and dedupes across commits", () => {
  // Injected git: two commits, the same blob carried forward, plus one older blob.
  const calls = [];
  const gitFn = (args) => {
    calls.push(args[0]);
    if (args[0] === "log") return "c2\nc1\n";
    if (args[0] === "ls-tree")
      return args[2] === "c2"
        ? "100644 blob bbb\t.playdreams/scripts/a.mjs\n"
        : "100644 blob aaa\t.playdreams/scripts/a.mjs\n";
    return "";
  };
  const catFileFn = (shas) => {
    // The whole point of the inverted walk: ONE batch, each unique blob read exactly once.
    assert.deepEqual([...shas].sort(), ["aaa", "bbb"]);
    return new Map([
      ["aaa", "v1"],
      ["bbb", "v2"],
    ]);
  };
  const map = buildStockHashMap({
    root: "/repo",
    paths: [".playdreams/scripts/a.mjs"],
    gitFn,
    catFileFn,
    existsFn: () => true,
    readFn: () => "v2", // working tree == the newest blob, so it must NOT add a third hash
  });
  assert.deepEqual(map[".playdreams/scripts/a.mjs"], [hashContent("v1"), hashContent("v2")].sort());
  assert.equal(calls.filter((c) => c === "ls-tree").length, 2, "one ls-tree per commit");
});

test("buildStockHashMap ignores paths this release no longer ships", () => {
  const gitFn = (args) =>
    args[0] === "log"
      ? "c1\n"
      : "100644 blob aaa\t.playdreams/scripts/a.mjs\n100644 blob zzz\t.playdreams/scripts/deleted.mjs\n";
  const map = buildStockHashMap({
    root: "/repo",
    paths: [".playdreams/scripts/a.mjs"],
    gitFn,
    catFileFn: (shas) => {
      assert.deepEqual(shas, ["aaa"], "a dropped path never even gets its blob read");
      return new Map([["aaa", "v1"]]);
    },
    existsFn: () => false,
    readFn: () => "",
  });
  assert.deepEqual(Object.keys(map), [".playdreams/scripts/a.mjs"]);
});

test("mergeStockHashes unions the write onto the committed file without dropping shipped hashes", () => {
  // The consumer scenario: a shallow clone's `git log` no longer reaches the oldest blobs, so the
  // freshly-computed map is a SUBSET of what shipped. `computed` here has lost h1 for a.mjs.
  const computed = {
    "a.mjs": ["h2", "h3"], // working tree sees h2/h3; the shallow history dropped h1
    "b.mjs": ["h5"], // a key with no committed counterpart yet
  };
  const committed = {
    "a.mjs": ["h1", "h2"], // h1 is the SHIPPED historical hash a plain overwrite would drop
    "gone.mjs": ["h9"], // a path this release no longer ships — must NOT survive the write
  };
  const merged = mergeStockHashes(computed, committed);

  // 1. anti-loss (THE BUG): a committed hash absent from the computed set survives the union.
  assert.ok(merged["a.mjs"].includes("h1"), "a shipped historical hash must never be dropped");
  // 3. new computed hashes are added.
  assert.ok(merged["a.mjs"].includes("h3"), "a new working-tree hash is added");
  assert.deepEqual(merged["b.mjs"], ["h5"], "a computed-only key is written as-is");
  // 4. deduped + sorted (h2 is in both inputs; it appears once, and the list is sorted).
  assert.deepEqual(merged["a.mjs"], ["h1", "h2", "h3"]);
  // 2. no-strays: a committed key absent from the computed map is dropped (keeps checkStockHashes
  //    happy — a stray committed key is a flagged failure class).
  assert.ok(!("gone.mjs" in merged), "an out-of-scope committed key must not persist");
  assert.deepEqual(Object.keys(merged).sort(), ["a.mjs", "b.mjs"]);
});

test("mergeStockHashes falls back to the computed map when there is no committed file", () => {
  const computed = { "a.mjs": ["h1", "h2"] };
  // A fresh generation (no file yet) must still work — never throw, just write the computed map.
  assert.deepEqual(mergeStockHashes(computed, null), { "a.mjs": ["h1", "h2"] });
  assert.deepEqual(mergeStockHashes(computed, undefined), { "a.mjs": ["h1", "h2"] });
  // The union output round-trips through checkStockHashes as a clean superset.
  assert.deepEqual(checkStockHashes(mergeStockHashes(computed, { "a.mjs": ["h0"] }), computed), []);
});

test("shippedInScopePaths excludes what install() never classifies", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const paths = shippedInScopePaths({ root: REPO_ROOT });
  assert.ok(paths.length > 300, `expected the wide scope, got ${paths.length}`);
  // *.test.mjs is excluded from shipping, so a key for one could never match anything.
  assert.ok(!paths.some((p) => p.endsWith(".test.mjs")), "test files never ship, never classify");
  assert.ok(!paths.some((p) => p.startsWith(".playdreams/mcp-servers/")), "vendored npm trees");
  assert.ok(!paths.some((p) => p.startsWith("_bmad/")), "vendored, never-edit");
  assert.ok(!paths.some((p) => p.includes("/node_modules/")));
  // and the surfaces that motivated the wide scope ARE covered
  for (const p of [
    ".playdreams/scripts/emit-godot.mjs",
    ".playdreams/scripts/ui-resolve.mjs",
    ".playdreams/engine-maps/godot.json",
    ".playdreams/hooks/session-banner.mjs",
    ".claude/commands/upgrade-engine.md",
    ".playdreams/harness-doctrine.md",
    ".playdreams/scripts/model-router.mjs",
  ])
    assert.ok(paths.includes(p), `${p} must be protected`);
  // a seed under a scope prefix is owned by the seed branch alone
  assert.ok(!paths.includes(".claude/commands/reconcile.md"));
});

test("cleanup-only keys: engine-owned shipped paths OUTSIDE the managed scope (fixture)", () => {
  const root = makeTempDir("stock-cleanup-");
  const put = (rel, text = "x\n") => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  try {
    const files = [
      ".playdreams/scripts/a.mjs", // managed scope
      ".playdreams/engines/godot/x.md", // managed scope (engines/ already is)
      ".playdreams/mcp-servers/godot-game-engineering/server.ts", // cleanup
      ".playdreams/mcp-servers/godot-game-engineering/node_modules/dep/i.js", // never ships
      ".playdreams/mcp-servers/godot-game-engineering/v.test.mjs", // never ships
      ".playdreams/mcp-servers/package.json", // shared: backed up when edited
      ".playdreams/code-templates/popup_kit/popup.gd", // cleanup
      "autoloads/capture_flow.gd", // engine-tagged helper seed: cleanup
      "autoloads/screenshot.gd", // SEED_IF_ABSENT: covered by seed-hashes.json, no key here
      "_bmad/x.md", // vendored, shared: backed up when edited
      "LICENSE", // a plain copy: no key
    ];
    for (const f of files) put(f);
    const manifest = {
      managed: {
        directories: [
          ".playdreams/engines/",
          ".playdreams/mcp-servers/godot-game-engineering/",
          ".playdreams/code-templates/",
          "_bmad/",
        ],
        files: [
          ".playdreams/scripts/a.mjs",
          ".playdreams/mcp-servers/package.json",
          "autoloads/capture_flow.gd",
          "autoloads/screenshot.gd",
          "LICENSE",
        ],
      },
    };
    const shared = [".playdreams/mcp-servers/package.json", "_bmad/x.md"];
    const cleanup = [
      ".playdreams/code-templates/popup_kit/popup.gd",
      ".playdreams/mcp-servers/godot-game-engineering/server.ts",
      "autoloads/capture_flow.gd",
    ];
    assert.deepEqual(shippedCleanupPaths({ root, manifest }), cleanup);
    const inScope = shippedInScopePaths({ root, manifest });
    assert.deepEqual(inScope, [".playdreams/engines/godot/x.md", ".playdreams/scripts/a.mjs"]);
    assert.deepEqual(shippedBackupPaths({ root, manifest }), [...cleanup, ...shared].sort());
    assert.deepEqual(
      shippedHashKeyPaths({ root, manifest }),
      [...inScope, ...cleanup, ...shared].sort(),
    );
    // MANAGED_HASH_SCOPES is NOT widened: install() never classifies a cleanup key.
    for (const p of cleanup) assert.equal(inManagedHashScope(p), false, p);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retired files use harness history only and keep their stock hashes on export", () => {
  const root = makeTempDir("retired-stock-");
  const dir = ".playdreams/personas/retired";
  const rel = `${dir}/agent.md`;
  mkdirSync(join(root, dir), { recursive: true });
  const manifest = { managed: { removeIfPresent: [dir] } };
  writeFileSync(join(root, ".playdreams/template-manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(root, rel), "personal edits");
  mkdirSync(join(root, "harness-dev"));
  const map = buildStockHashMap({
    root,
    gitFn: (args) => (args.includes("--raw") ? `:100644 000000 aaa 000 D\t${rel}\n` : ""),
    catFileFn: () => new Map([["aaa", "old worker"]]),
  });
  assert.deepEqual(map, { [rel]: [hashContent("old worker")] });
  writeFileSync(join(root, STOCK_HASHES_PATH), JSON.stringify(map));
  assert.ok(shippedHashKeyPaths({ root }).includes(rel));
  assert.equal(main(["--root", root]), 0);
  assert.deepEqual(JSON.parse(readFileSync(join(root, STOCK_HASHES_PATH), "utf8")), map);
});

test("--root: hashes another tree's working files, merges its own file, drops strays", () => {
  const root = makeTempDir("stock-root-");
  try {
    const rel = ".playdreams/scripts/a.mjs";
    mkdirSync(join(root, ".playdreams", "scripts"), { recursive: true });
    writeFileSync(join(root, rel), "export const a = 1;\n");
    const manifest = { managed: { directories: [".playdreams/scripts/"], files: [] } };
    writeFileSync(join(root, ".playdreams/template-manifest.json"), JSON.stringify(manifest));
    const prior = { [rel]: ["0".repeat(64)], ".playdreams/scripts/gone.mjs": ["1".repeat(64)] };
    writeFileSync(join(root, STOCK_HASHES_PATH), JSON.stringify(prior));
    assert.equal(main(["--root", root]), 0);
    const out = JSON.parse(readFileSync(join(root, STOCK_HASHES_PATH), "utf8"));
    assert.deepEqual(Object.keys(out), [rel], "stray key dropped, live key kept");
    assert.ok(out[rel].includes(hashContent("export const a = 1;\n")), "current hash present");
    assert.ok(out[rel].includes("0".repeat(64)), "shipped historical hash kept (union)");
    assert.throws(() => main(["--root"]), /needs a directory/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
