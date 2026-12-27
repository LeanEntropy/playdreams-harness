// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_GITIGNORE_MARKER, install } from "./install-into.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
test("install(): a Unity install ignores the MCP credential; godot/web do not", () => {
  for (const { engine, present } of [
    { engine: "unity", present: true },
    { engine: "godot", present: false },
    { engine: "web", present: false },
  ]) {
    const tmp = makeTempDir(`gitignore-engine-${engine}-`);
    try {
      writeFileSync(join(tmp, ".gitignore"), "Assets/\n");
      const report = install({
        sourceRoot: smallSource(),
        targetRoot: tmp,
        includeCodeTemplates: false,
        engine,
      });
      assert.equal(report.gitignoreMerged, true, `${engine}: the block is merged`);
      const out = readFileSync(join(tmp, ".gitignore"), "utf8");
      assert.match(out, /Assets\//, "the project's own line survives");
      assert.match(out, /^node_modules\/$/m, "the engine-agnostic harness block is always present");
      assert.equal(
        /^mcpServer\.json$/m.test(out),
        present,
        `${engine}: unity credential rule ${present ? "present" : "absent"}`,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("install() brings a pre-`**/` project's .gitignore forward (the update path)", () => {
  // The consumer-facing half of the fix. update-harness.mjs runs install(), whose "gitignore"
  // decision used to be append-if-marker-absent — so a project that installed before the `**/`
  // rules kept its root-anchored ones forever and stayed able to commit a stray state dir.
  const tmp = makeTempDir("gitignore-update-");
  try {
    const stale = `Library/\n\n${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n.env\n.playdreams/var/state/\n`;
    writeFileSync(join(tmp, ".gitignore"), stale);
    const report = install({
      sourceRoot: smallSource(),
      targetRoot: tmp,
      includeCodeTemplates: false,
    });
    assert.equal(report.gitignoreMerged, true, "the stale block must be topped up");
    const out = readFileSync(join(tmp, ".gitignore"), "utf8");
    assert.match(out, /\*\*\/\.playdreams\/var\/state\//, "the subdirectory-safe rule arrives");
    assert.match(out, /Library\//, "the project's own lines survive");
    assert.equal(out.match(/^node_modules\/$/gm).length, 1, "no duplicate rules");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
