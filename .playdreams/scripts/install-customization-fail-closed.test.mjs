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
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { install } from "./install-into.mjs";
import { EMIT, isHarnessRepo, REPO_ROOT, readT } from "./install-into-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
const tmp = (tag) => makeTempDir(`pd-${tag}-`);

test("REAL FS: fail-closed — a managed file the hash manifest forgot is preserved, not lost", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const proj = tmp("fail-closed");
  const src = tmp("fail-closed-src");
  try {
    // A source whose stock-hashes.json is missing one key — exactly what a stale or
    // under-covering generator produces. Under fail-OPEN this file would be overwritten.
    install({ sourceRoot: REPO_ROOT, targetRoot: src, includeCodeTemplates: false });
    const hashes = JSON.parse(readT(src, ".playdreams/stock-hashes.json"));
    assert.ok(hashes[EMIT], "the key must exist before we remove it");
    delete hashes[EMIT];
    writeFileSync(join(src, ".playdreams/stock-hashes.json"), JSON.stringify(hashes, null, 2));

    const opts = { sourceRoot: src, targetRoot: proj, includeCodeTemplates: false };
    install(opts);
    writeFileSync(join(proj, EMIT), "// truncated to match no historical hash\n");
    // With the recorded base, upstream provably did not change it: kept, no sidecar.
    assert.ok(install(opts).keptLocal.includes(EMIT), "the recorded base settles it");
    // Without a base (a pre-record project) nothing proves it: today's fail-closed path.
    rmSync(join(proj, ".playdreams", "install-base"), { recursive: true, force: true });
    const report = install(opts);

    assert.equal(
      readT(proj, EMIT),
      "// truncated to match no historical hash\n",
      "unprovable => preserved; the failure direction is 'too much kept', never data loss",
    );
    assert.ok(report.unknownManaged.includes(EMIT), "and loudly reported as unverifiable");
    assert.ok(existsSync(join(proj, `${EMIT}.harness-new`)), "with the incoming version alongside");
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(src, { recursive: true, force: true });
  }
});
