// @policy-exempt: real-filesystem installer end-to-end tests, slow; the full suite runs them
// REAL-FILESYSTEM installer tests. The mock-fs tests in install-into*.test.mjs assert the SHAPE
// of a decision; these run the actual CLIs and the actual install() over real files, on
// disk. That distinction is the point: a mock fs will happily accept a wrong-but-consistent
// path, and a green unit test over a mocked runner is what let the original incident ship.
//
// HARNESS-REPO-ONLY (the harness-dev/ marker, same as install-into.test.mjs). The source is cut down
// (lib/prepared-project-testkit.mjs); install-customization-smoke.test.mjs installs all of it.
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { install } from "./install-into.mjs";
import {
  appendT,
  EMIT,
  GODOT_MAP,
  HOOK,
  isHarnessRepo,
  MARKER,
  readT,
  UIRES,
  UPGRADE_CMD,
} from "./install-into-testkit.mjs";
import { smallSource, sourceWithHistory } from "./lib/prepared-project-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
const EDITED = [EMIT, UIRES, HOOK];
const tmp = (tag) => makeTempDir(`pd-${tag}-`);

// --- managed harness code survives an update (Item 2) ---
//
// THE incident this whole effort exists to fix: a consumer extended emit-godot.mjs and
// ui-resolve.mjs, and the next update overwrote both with no warning and no sidecar. These run
// the REAL install() on a REAL temp tree, because that is the only thing that
// proves it — the mock-fs tests assert the shape of a decision, not what lands on disk.

test("REAL FS: a project's edits to harness modules survive an update upstream did not touch", (t) => {
  if (!isHarnessRepo) return t.skip("installed project — needs the harness source tree");
  const proj = tmp("managed");
  const opts = {
    sourceRoot: smallSource(...EDITED),
    targetRoot: proj,
    includeCodeTemplates: false,
  };
  try {
    install(opts); // a real, complete stock install

    // case A — the clobber. Both of the reported files, plus the wide-scope surfaces.
    for (const rel of EDITED) appendT(proj, rel, MARKER);
    appendT(proj, UPGRADE_CMD, "\n<!-- project note -->\n"); // shipped but NOT a seed
    // case D — the engine-map data file, the third verified clobber.
    const map = JSON.parse(readT(proj, GODOT_MAP));
    map.fonts = { body: "res://fonts/mine.ttf" };
    writeFileSync(join(proj, GODOT_MAP), JSON.stringify(map, null, 2));

    const report = install(opts);

    // Same source twice: upstream did not change any of these since the recorded base, so the
    // edit is kept with NO sidecar (the conflict -> sidecar path: install-base-fixture.test.mjs).
    for (const rel of EDITED) {
      assert.ok(readT(proj, rel).includes("PROJECT_MARKER"), `${rel} kept the project's edit`);
      assert.ok(report.keptLocal.includes(rel), `${rel} is reported, not silent`);
      assert.ok(!report.customizedManaged.includes(rel), `${rel} is not a phantom sidecar`);
      assert.ok(!existsSync(join(proj, `${rel}.harness-new`)), `${rel} gets no sidecar`);
    }
    assert.ok(readT(proj, UPGRADE_CMD).includes("project note"), "non-seed command doc survives");
    assert.equal(
      JSON.parse(readT(proj, GODOT_MAP)).fonts.body,
      "res://fonts/mine.ttf",
      "case D: the engine-map edit survives",
    );
    assert.ok(report.keptLocal.includes(GODOT_MAP), "and is reported as kept");

    // case B — false-positive control. An untouched module must NOT be called customized;
    // if this fires, the classifier is noise and consumers will learn to ignore it.
    const untouched = ".playdreams/scripts/mcp-build.mjs";
    assert.ok(
      !report.customizedManaged.includes(untouched) && !report.unknownManaged.includes(untouched),
      "an untouched module is never flagged",
    );
    assert.ok(!existsSync(join(proj, `${untouched}.harness-new`)), "and gets no sidecar");
    assert.deepEqual(
      report.unknownManaged,
      [],
      "a complete stock-hashes.json leaves nothing unverifiable on a clean install " +
        "— regenerate with: node .playdreams/scripts/gen-stock-hashes.mjs",
    );
  } finally {
    rmSync(proj, { recursive: true, force: true });
  }
});

test("REAL FS: untouched OLD stock still refreshes — preservation is not a freeze", (t) => {
  if (!isHarnessRepo) return t.skip("installed project");
  const proj = tmp("stale-stock");
  // An older shipped version: its hash is in the source's stock-hashes.json, its text nowhere. That the
  // real list keeps the hashes of real old versions: install-shipped-bundles.test.mjs.
  const old = "// an older shipped version\n";
  const sourceRoot = sourceWithHistory({ [EMIT]: [old] }, EMIT);
  const opts = { sourceRoot, targetRoot: proj, includeCodeTemplates: false };
  try {
    install(opts);

    // case C.
    const current = readT(sourceRoot, EMIT);
    writeFileSync(join(proj, EMIT), old);
    // A project of that time has no record of what was installed. With one, old lines are a choice
    // (lib/install-base-chosen.test.mjs).
    rmSync(join(proj, ".playdreams/install-base"), { recursive: true });

    const report = install(opts);
    assert.equal(readT(proj, EMIT), current, "stale stock updated to the current version");
    assert.ok(!existsSync(join(proj, `${EMIT}.harness-new`)), "and no sidecar was written");
    assert.ok(!report.customizedManaged.includes(EMIT), "never mistaken for a customization");
  } finally {
    rmSync(proj, { recursive: true, force: true });
  }
});
