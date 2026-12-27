// @policy-exempt: real-filesystem installer end-to-end tests, slow; the full suite runs them
// REAL-FILESYSTEM installer tests. The mock-fs tests in install-into*.test.mjs assert the SHAPE
// of a decision; these run the actual CLIs and the actual install() over the actual repo, on
// disk. That distinction is the point: a mock fs will happily accept a wrong-but-consistent
// path, and a green unit test over a mocked runner is what let the original incident ship.
//
// HARNESS-REPO-ONLY (the harness-dev/ marker, same as install-into.test.mjs). This file installs the
// WHOLE checkout, once: the other converted installer tests use a cut-down source
// (lib/prepared-project-testkit.mjs) and rely on this one for "every shipped file arrives and loads".
import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { install } from "./install-into.mjs";
import { isHarnessRepo, REPO_ROOT } from "./install-into-testkit.mjs";
import { installDifferences } from "./lib/prepared-project-testkit.mjs";
import { fixedGitDir, makeTempDir } from "./lib/test-tmp.mjs";
import { smokeImport, smokeImportTargets } from "./smoke-import.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
process.env.GIT_DIR = fixedGitDir(); // the installer asks for this checkout's commit
const proj = makeTempDir("pd-smoke-import-");
before(() => {
  if (isHarnessRepo)
    install({ sourceRoot: REPO_ROOT, targetRoot: proj, includeCodeTemplates: false });
});

test("REAL FS: a full install holds exactly the shipped files, byte for byte", async (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  // No engine is known and code templates are off: these stay out, everything else ships.
  const withheld = ["autoloads/", ".playdreams/code-templates/"];
  const found = await installDifferences(proj, { withheld, made: [".claude/engine-manual.md"] });
  assert.deepEqual(found, { missing: [], extra: [], wrong: [] });
});

test("REAL FS: the smoke-import gate finds a broken module and clears a healthy tree", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  // A MANAGED module broken by a mixed-version tree is what the gate exists to catch.
  const managed = join(proj, ".playdreams", "scripts", "harness-status.mjs");
  const original = readFileSync(managed, "utf8");
  writeFileSync(managed, 'import "./does-not-exist.mjs";\n');
  // A PROJECT-authored script with an unguarded top-level side effect must never run.
  const marker = join(proj, "PROJECT-SCRIPT-RAN");
  const own = join(proj, ".playdreams", "scripts", "curate-levels.mjs");
  writeFileSync(
    own,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`,
  );

  // Only these two of what the gate finds in the real tree: a failing batch is retried one by one.
  const targets = smokeImportTargets(proj).filter((f) =>
    /\/(harness-status|curate-levels)\.mjs$/.test(f),
  );
  const bad = smokeImport(proj, { targets });
  assert.ok(
    bad.failures.some((f) => f.path.endsWith("/harness-status.mjs")),
    `the broken module must be named, got: ${JSON.stringify(bad.failures)}`,
  );
  assert.equal(existsSync(marker), false, "the project's own script was executed");
  assert.equal(bad.parseOnly, 1, "and it got the parse-only check instead");

  writeFileSync(managed, original);
  unlinkSync(own);
  const good = smokeImport(proj);
  assert.deepEqual(
    good.failures,
    [],
    // Open question 6 in the plan: measure whether stock needs an allowlist. It does not —
    // so any future failure here is real signal rather than known noise.
    `a clean install must import cleanly, so no allowlist is needed: ${JSON.stringify(good.failures)}`,
  );
  assert.ok(good.checked > 100, "and it actually covered the tree");
});
