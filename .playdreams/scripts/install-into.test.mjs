// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  classifySeed,
  copyDecision,
  DENIED_DIR_NAMES,
  hashContent,
  install,
  isExcludedPath,
  normalizeForHash,
  SEED_HASHES_PATH,
} from "./install-into.mjs";
import { REPO_ROOT } from "./install-into-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
test("isExcludedPath: node_modules always excluded; code-templates conditional", () => {
  assert.equal(isExcludedPath(".playdreams/scripts/node_modules/pngjs/index.js"), true);
  assert.equal(
    isExcludedPath(".playdreams/code-templates/flappy/x.gd", { includeCodeTemplates: false }),
    true,
  );
  assert.equal(
    isExcludedPath(".playdreams/code-templates/flappy/x.gd", { includeCodeTemplates: true }),
    false,
  );
  assert.equal(isExcludedPath(".playdreams/scripts/mcp-build.mjs"), false);
});

// --- packaging: engines/ ships wholesale; build-junk + unit tests never ship from it ---

test("isExcludedPath: build-junk dir names (dist/test-results/playwright-report) and *.test.mjs are denied anywhere", () => {
  assert.equal(
    isExcludedPath(".playdreams/engines/web/templates/phaser-vite/node_modules/vite/index.js"),
    true,
  );
  assert.equal(
    isExcludedPath(".playdreams/engines/web/templates/phaser-vite/dist/index.html"),
    true,
  );
  assert.equal(
    isExcludedPath(".playdreams/engines/web/templates/phaser-vite/test-results/report.json"),
    true,
  );
  assert.equal(
    isExcludedPath(".playdreams/engines/web/templates/phaser-vite/playwright-report/index.html"),
    true,
  );
  assert.equal(isExcludedPath(".playdreams/engines/unity/mcp-wrap/batch.test.mjs"), true);
  assert.equal(isExcludedPath(".playdreams/engines/web/templates/phaser-vite/src/main.ts"), false);
  assert.equal(isExcludedPath(".playdreams/engines/web/templates/phaser-vite/package.json"), false);
  // sanity: DENIED_DIR_NAMES is the single shared deny-list install-into AND update-harness
  // both consume (update-harness delegates entirely to install-into's install()).
  for (const name of ["node_modules", "dist", "test-results", "playwright-report"]) {
    assert.ok(DENIED_DIR_NAMES.has(name), `${name} must be in the shared deny-list`);
  }
});

test("EXCLUSION MECHANISM: a fixture node_modules/dist/test-results/playwright-report file under a managed directory never ships (dry-run install)", () => {
  // Simulates exactly what the phaser-vite template risks: it ships its own package.json,
  // and a user/agent may `npm install` / `vite build` / run Playwright in-tree. Build a
  // minimal synthetic harness source (own manifest, own managed directory) so this test
  // doesn't depend on the real template existing yet.
  const src = makeTempDir("ship-exclude-src-");
  const dst = makeTempDir("ship-exclude-dst-");
  try {
    const mod = join(src, ".playdreams", "engines", "web", "templates", "phaser-vite");
    mkdirSync(join(mod, "src"), { recursive: true });
    mkdirSync(join(mod, "node_modules", "vite"), { recursive: true });
    mkdirSync(join(mod, "dist"), { recursive: true });
    mkdirSync(join(mod, "test-results"), { recursive: true });
    mkdirSync(join(mod, "playwright-report"), { recursive: true });
    writeFileSync(join(mod, "src", "main.ts"), "export {};\n");
    writeFileSync(join(mod, "package.json"), "{}\n");
    writeFileSync(join(mod, "node_modules", "vite", "index.js"), "junk\n");
    writeFileSync(join(mod, "dist", "index.html"), "junk\n");
    writeFileSync(join(mod, "test-results", "r.json"), "junk\n");
    writeFileSync(join(mod, "playwright-report", "index.html"), "junk\n");
    mkdirSync(join(src, ".playdreams"), { recursive: true });
    writeFileSync(
      join(src, ".playdreams", "template-manifest.json"),
      JSON.stringify({
        managed: { directories: [".playdreams/engines/"], files: [] },
      }),
    );
    const report = install({ sourceRoot: src, targetRoot: dst, dryRun: true });
    const copied = new Set(report.copied);
    assert.ok(
      copied.has(".playdreams/engines/web/templates/phaser-vite/src/main.ts"),
      "real source file must ship",
    );
    assert.ok(
      copied.has(".playdreams/engines/web/templates/phaser-vite/package.json"),
      "template package.json must ship",
    );
    for (const junk of [
      ".playdreams/engines/web/templates/phaser-vite/node_modules/vite/index.js",
      ".playdreams/engines/web/templates/phaser-vite/dist/index.html",
      ".playdreams/engines/web/templates/phaser-vite/test-results/r.json",
      ".playdreams/engines/web/templates/phaser-vite/playwright-report/index.html",
    ])
      assert.ok(!copied.has(junk), `${junk} must NOT ship`);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});

test("install ships engines/ wholesale (godot + unity real files land; mcp-wrap unit tests excluded)", () => {
  const tmp = makeTempDir("engines-ship-");
  try {
    const report = install({
      sourceRoot: REPO_ROOT,
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    const copied = new Set(report.copied.map((r) => r.replaceAll("\\", "/")));
    for (const f of [
      ".playdreams/engines/godot/README.md",
      ".playdreams/engines/godot/mcp.json",
      ".playdreams/engines/godot/agent-extensions/coding-standards.md",
      ".playdreams/engines/unity/README.md",
      ".playdreams/engines/unity/mcp-wrap/client.mjs",
      ".playdreams/engines/unity/mcp-wrap/templates/Editor/McpBatch.cs",
    ])
      assert.ok(copied.has(f), `install must deliver ${f} to a project`);
    const leakedTests = [...copied].filter(
      (r) => r.startsWith(".playdreams/engines/") && r.endsWith(".test.mjs"),
    );
    assert.deepEqual(leakedTests, [], `engine unit tests must not ship: ${leakedTests.join(", ")}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a second identical install reports unchanged, not copied (accurate change preview)", () => {
  const tmp = makeTempDir("install-unchanged-");
  try {
    const first = install({ sourceRoot: REPO_ROOT, targetRoot: tmp, includeCodeTemplates: false });
    assert.ok(first.copied.length > 0, "first install copies the framework");
    assert.equal(first.unchanged.length, 0, "nothing pre-exists on a fresh install");
    const second = install({ sourceRoot: REPO_ROOT, targetRoot: tmp, includeCodeTemplates: false });
    assert.ok(second.unchanged.length > 0, "second install detects unchanged files");
    assert.ok(
      second.copied.length < first.copied.length,
      "copied now reflects only real changes (≈0), not raw write count",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// --- seed auto-refresh (the stock-but-stale path) ---

test("normalizeForHash strips BOM, normalizes CRLF, trims ends", () => {
  const a = normalizeForHash("﻿# Title\r\nbody\r\n\n");
  const b = normalizeForHash("# Title\nbody");
  assert.equal(a, b);
});

test("hashContent is normalization-invariant (BOM/CRLF don't change the hash)", () => {
  assert.equal(hashContent("﻿x\r\ny\n"), hashContent("x\ny"));
  assert.notEqual(hashContent("x"), hashContent("y"));
});

test("classifySeed: current vs stale-stock vs customized", () => {
  const current = "v3 stock\n";
  const old = "v1 stock\n";
  const stockHashes = [hashContent("v1 stock"), hashContent("v2 stock"), hashContent(current)];
  assert.equal(classifySeed(current, current, stockHashes), "current");
  assert.equal(classifySeed(old, current, stockHashes), "stale-stock");
  assert.equal(classifySeed("hand-edited by user", current, stockHashes), "customized");
  // CRLF target still recognized as stale stock
  assert.equal(classifySeed("v1 stock\r\n", current, stockHashes), "stale-stock");
});

test("copyDecision honors seedDisposition: stale-stock -> refresh, else preserve", () => {
  // a refreshable seed (command doc) — NOT CLAUDE.md/AGENTS.md, which are never refreshed
  const RECON = ".claude/commands/reconcile.md";
  assert.equal(
    copyDecision(RECON, { targetExists: true, seedDisposition: "stale-stock" }),
    "refresh",
  );
  assert.equal(copyDecision(RECON, { targetExists: true, seedDisposition: "customized" }), "skip");
  assert.equal(copyDecision(RECON, { targetExists: true, seedDisposition: "current" }), "skip");
  // force always wins over disposition
  assert.equal(
    copyDecision(RECON, { targetExists: true, force: true, seedDisposition: "customized" }),
    "copy",
  );
});

test("CLAUDE.md/AGENTS.md are project-owned: never refresh, even when stale-stock", () => {
  for (const p of ["CLAUDE.md", "AGENTS.md"]) {
    assert.equal(
      copyDecision(p, { targetExists: true, seedDisposition: "stale-stock" }),
      "skip",
      `${p} must never refresh`,
    );
    assert.equal(copyDecision(p, { targetExists: false }), "copy", `${p} still seeds when absent`);
    assert.equal(
      copyDecision(p, { targetExists: true, force: true }),
      "copy",
      `${p} still obeys --force`,
    );
  }
});

test("install auto-refreshes a stale-stock seed but preserves a customized one", () => {
  const RECON = ".claude/commands/reconcile.md"; // a refreshable seed (CLAUDE.md/AGENTS.md never refresh)
  const fsLike = (() => {
    const files = {
      // source (harness): manifest + seed-hashes + the seed files themselves
      ".playdreams/template-manifest.json": JSON.stringify({
        managed: { files: [RECON, ".mcp.json"], directories: [] },
      }),
      [SEED_HASHES_PATH]: JSON.stringify({ [RECON]: [hashContent("OLD stock")] }),
      [RECON]: "NEW stock",
      ".mcp.json": "{ stock mcp }",
      // target project: a STALE-stock command doc + a CUSTOMIZED .mcp.json
      [`target/${RECON}`]: "OLD stock",
      "target/.mcp.json": "{ hand authored }",
    };
    const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
    return {
      _files: files,
      readFileSync: (p) => {
        const k = norm(p);
        if (k in files) return files[k];
        throw new Error("ENOENT " + k);
      },
      existsSync: (p) => norm(p) in files,
      mkdirSync: () => {},
      writeFileSync: (p, c) => {
        files[norm(p)] = c;
      },
      readdirSync: () => [],
    };
  })();
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.refreshed, [RECON], "stale stock command doc refreshed");
  assert.equal(fsLike._files[`target/${RECON}`], "NEW stock", "content updated to current");
  assert.ok(report.skipped.includes(".mcp.json"), "customized .mcp.json preserved");
  assert.equal(
    fsLike._files["target/.mcp.json"],
    "{ hand authored }",
    "customized content untouched",
  );
});
