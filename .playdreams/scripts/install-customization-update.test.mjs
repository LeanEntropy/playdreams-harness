// @policy-exempt: real-filesystem installer end-to-end tests, slow; the full suite runs them
// REAL-FILESYSTEM installer tests. The mock-fs tests in install-into*.test.mjs assert the SHAPE
// of a decision; these run the actual CLIs and the actual install() over the actual repo, on
// disk. That distinction is the point: a mock fs will happily accept a wrong-but-consistent
// path, and a green unit test over a mocked runner is what let the original incident ship.
//
// HARNESS-REPO-ONLY (the harness-dev/ marker, same as install-into.test.mjs) — these need the source
// tree. They check decisions, so they install a cut-down copy of it and start from a copy of one
// installed project (lib/prepared-project-testkit.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { hashContent, install } from "./install-into.mjs";
import { isHarnessRepo, RECON, REPO_ROOT } from "./install-into-testkit.mjs";
import { BASE_MANIFEST_REL } from "./lib/install-base.mjs";
import { preparedProject, runInstall, smallSource } from "./lib/prepared-project-testkit.mjs";
import { fixedGitDir, makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { signedTestSource } from "./lib/update-release-testkit.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
process.env.GIT_DIR = fixedGitDir(); // the installer asks for this checkout's commit
const installed = (tag) => preparedProject(smallSource(), "--engine", "godot").copy(`pd-${tag}-`);

test("BOOTSTRAP: the update runs the FETCHED installer, not the project's installed one", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — needs two harness trees");
  // A project on the harness, installed for real, before installs recorded their version: with the
  // record, an update from the same commit would end at "already up to date".
  const proj = installed("bootstrap");
  unlinkSync(join(proj, ".playdreams", "harness-version.json"));

  // Sabotage the PROJECT'S OWN installer so that calling it is detectable. Surgical: only
  // install()'s first statement is prefixed, every other export stays intact (eject.mjs and
  // migrate-layout.mjs import from this module too).
  const localInstaller = join(proj, ".playdreams", "scripts", "install-into.mjs");
  const sentinel = join(proj, "LOCAL-INSTALLER-RAN");
  const ANCHOR = "  const fsLike = withOverlayFs(baseFs, sourceRoot);"; // only install() has it
  const original = readFileSync(localInstaller, "utf8");
  assert.ok(original.includes(ANCHOR), "sabotage anchor must exist in the shipped installer");
  assert.equal(original.split(ANCHOR).length, 2, "and nowhere else");
  writeFileSync(
    localInstaller,
    original.replace(
      ANCHOR,
      `  nodeFs.writeFileSync(${JSON.stringify(sentinel)}, "ran");\n${ANCHOR}`,
    ),
  );

  // Delete a framework file so a real install has something observable to restore. It must
  // sit OUTSIDE the updater's own import graph — deleting e.g. scripts/paths.mjs makes the
  // updater itself unloadable, which tests nothing.
  const canary = join(proj, ".playdreams", "engines", "godot", "README.md");
  assert.ok(existsSync(canary), "canary must have been installed");
  unlinkSync(canary);

  // Drive the PROJECT'S installed update-harness.mjs against the current repo as source.
  // Imported rather than shelled through the CLI so the post-update migrate-layout spawn
  // stays out of the way; the bootstrap under test lives in runUpdate.
  const updater = pathToFileURL(join(proj, ".playdreams", "scripts", "update-harness.mjs")).href;
  const source = signedTestSource(smallSource(), proj);
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { runUpdate } from ${JSON.stringify(updater)};
         const res = await runUpdate({ cwd: ${JSON.stringify(proj)}, sourceFlag: ${JSON.stringify(source)} });
         if (!res.ok) { console.error("update failed"); process.exit(1); }`,
    ],
    { windowsHide: true, cwd: proj, encoding: "utf8" },
  );

  assert.ok(existsSync(canary), "the update must actually have installed something");
  assert.ok(
    !existsSync(sentinel),
    "the project's OWN install() was called — every installer fix would ship one release late",
  );
  assert.ok(
    !/could not load the fetched installer/.test(out),
    `loadInstaller fell back to the installed module:\n${out}`,
  );
});

test("REAL FS: an inline persona bullet moves to the overlay; agent.md takes upstream's", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — needs the harness source tree");
  const proj = installed("persona-overlay");
  const CIVI = ".playdreams/personas/civi/agent.md";
  const OVL = ".playdreams/var/civi/persona.md";
  const BULLET = "- Always ask which platform ships first.";
  const theirs = readFileSync(join(REPO_ROOT, CIVI), "utf8").replace(/\r\n/g, "\n");
  // The project sits on an OLDER civi (one line upstream has since changed: a disjoint edit
  // a 3-way merge would apply cleanly) and added a bullet of its own inline.
  const anchor = "## Return (one question at a time)";
  assert.ok(theirs.includes(anchor), "fixture anchor exists in the shipped persona");
  const older = theirs.replace(anchor, "## Return (one at a time)");
  const lines = older.split("\n");
  lines.splice(
    lines.findIndex((l) => l.startsWith("- **Conflict is information**")) + 1,
    0,
    BULLET,
  );
  writeFileSync(join(proj, CIVI), lines.join("\n"));
  const recPath = join(proj, BASE_MANIFEST_REL);
  const rec = JSON.parse(readFileSync(recPath, "utf8"));
  rec.files[CIVI] = hashContent(older);
  writeFileSync(recPath, JSON.stringify(rec, null, 2));
  writeFileSync(join(proj, ".playdreams/install-base/blobs", hashContent(older)), older);

  const report = install({
    sourceRoot: smallSource(),
    targetRoot: proj,
    includeCodeTemplates: false,
  });

  assert.ok(report.overlaid.includes(CIVI), JSON.stringify(report.overlaid));
  assert.equal(readFileSync(join(proj, CIVI), "utf8").replace(/\r\n/g, "\n"), theirs);
  assert.ok(!existsSync(join(proj, `${CIVI}.harness-new`)), "no sidecar");
  assert.equal(readFileSync(join(proj, OVL), "utf8"), `## Decisions (your heuristic)\n${BULLET}\n`);
  const pb = join(proj, ".playdreams/scripts/projection-build.mjs");
  const run = (args) =>
    execFileSync(process.execPath, [pb, ...args], {
      windowsHide: true,
      cwd: proj,
      encoding: "utf8",
      stdio: "pipe",
      env: spawnEnvForTests(),
    });
  run([]);
  assert.match(run(["--check"]), /OK/);
  assert.ok(readFileSync(join(proj, ".claude/agents/civi.md"), "utf8").includes(BULLET));
});

test("REAL CLI: install-into.mjs writes a .harness-new sidecar for a customized seed", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const proj = makeTempDir("pd-cli-sidecar-");
  // The defect was in the CLI's CALL to install(), not in install() — so drive the CLI.
  mkdirSync(join(proj, dirname(RECON)), { recursive: true });
  writeFileSync(join(proj, RECON), "# my own reconcile\n");
  // A fresh target declares no engine; the CLI requires one.
  runInstall(smallSource(), proj, "--engine", "godot", "--no-code-templates");
  assert.equal(
    readFileSync(join(proj, RECON), "utf8"),
    "# my own reconcile\n",
    "the customized seed survives",
  );
  assert.ok(
    existsSync(join(proj, `${RECON}.harness-new`)),
    "and the incoming version is saved alongside to diff/adopt",
  );
  assert.equal(
    readFileSync(join(proj, `${RECON}.harness-new`), "utf8"),
    readFileSync(join(REPO_ROOT, RECON), "utf8"),
    "sidecar holds the source version",
  );
});
