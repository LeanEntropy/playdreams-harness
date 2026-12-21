// @policy-exempt: real-filesystem installer end-to-end tests, slow; the full suite runs them
// REAL-FILESYSTEM installer tests. The mock-fs tests in install-into*.test.mjs assert the SHAPE
// of a decision; these run the actual CLIs and the actual install() over the actual repo, on
// disk. That distinction is the point: a mock fs will happily accept a wrong-but-consistent
// path, and a green unit test over a mocked runner is what let the original incident ship.
//
// HARNESS-REPO-ONLY (the harness-dev/ marker, same as install-into.test.mjs) — these need two
// real harness trees, so they never run in a consumer project's CI. Each install() copies
// ~1300 files, so the set is split across install-customization-*.test.mjs to keep every file
// well under the suite's per-file timeout.
import assert from "node:assert/strict";
import { existsSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { install } from "./install-into.mjs";
import { appendT, isHarnessRepo, MARKER, REPO_ROOT, readT, SHOT } from "./install-into-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
const tmp = (tag) => makeTempDir(`pd-${tag}-`);

test("REAL FS: a game-facing seed lands under gameDir, and a decline keeps it deleted", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const proj = tmp("gamedir-decline");
  // engine explicit: a fresh target declares none, and the harness's own config is no fallback.
  const opts = {
    sourceRoot: REPO_ROOT,
    targetRoot: proj,
    includeCodeTemplates: false,
    engine: "godot",
  };
  try {
    // 3a — the join. Only a real fs proves this: a mock fs accepts any consistent path.
    install({ ...opts, gameDir: "Game" });
    assert.ok(existsSync(join(proj, "Game", SHOT)), "autoload installs where the engine finds it");
    assert.ok(!existsSync(join(proj, SHOT)), "and not at the repo root, where it is inert");

    // 3b negative control — WITHOUT a decline the seed resurrects. This is what proves the
    // test exercises the resurrection path rather than an install that happened to skip a file.
    unlinkSync(join(proj, "Game", SHOT));
    install({ ...opts, gameDir: "Game" });
    assert.ok(existsSync(join(proj, "Game", SHOT)), "a deleted seed comes back on every update");

    // 3b — with the decline it stays gone.
    unlinkSync(join(proj, "Game", SHOT));
    writeFileSync(
      join(proj, ".playdreams", "declined.json"),
      JSON.stringify({ declined: [{ path: SHOT, reason: "own autoload" }] }, null, 2),
    );
    const report = install({ ...opts, gameDir: "Game" });
    assert.ok(!existsSync(join(proj, "Game", SHOT)), "declined seed stays deleted");
    assert.ok(report.declined.includes(SHOT), "and the decision is reported, not silent");
  } finally {
    rmSync(proj, { recursive: true, force: true });
  }
});

test("REAL FS: a seed under a managed prefix keeps exactly ONE disposition", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const proj = tmp("seed-precedence");
  const opts = { sourceRoot: REPO_ROOT, targetRoot: proj, includeCodeTemplates: false };
  const ROUTER = ".playdreams/scripts/model-router.mjs";
  try {
    install(opts);
    appendT(proj, ROUTER, MARKER); // project-owned by contract, and under a scope prefix
    const report = install(opts);

    assert.ok(readT(proj, ROUTER).includes("PROJECT_MARKER"), "the project's router survives");
    assert.ok(report.keptLocal.includes(ROUTER), "kept against its recorded seed base");
    assert.ok(!report.customized.includes(ROUTER), "upstream did not change it: no seed sidecar");
    assert.ok(
      !report.customizedManaged.includes(ROUTER) && !report.unknownManaged.includes(ROUTER),
      "and never ALSO as managed code — one file, one disposition",
    );
  } finally {
    rmSync(proj, { recursive: true, force: true });
  }
});
