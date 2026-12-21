// smoke-import: a module that exits at import must not end its batch as a silent pass.
// Split from smoke-import.test.mjs to keep each file under the line cap.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SMOKE_DONE, smokeImport } from "./smoke-import.mjs";

const allManaged = (...files) => ({ managed: { files } });

test("the sentinel is the literal the child prints", () => {
  assert.equal(SMOKE_DONE, "__PD_SMOKE_DONE__");
});

test("a batch whose output lacks the done-sentinel is retried one by one", () => {
  // Module 2 of 3 calls process.exit(0) at top level: the batch child exits 0 but never reaches
  // the sentinel printed after the imports.
  const run = (code) => {
    if (code.includes("exits.mjs")) return ""; // process exited 0 before the sentinel
    if (code.includes("broken.mjs")) {
      const e = new Error("Command failed");
      e.stderr = "SyntaxError: The requested module './x.mjs' does not provide an export";
      throw e;
    }
    return `${SMOKE_DONE}\n`;
  };
  const res = smokeImport("/root", {
    targets: ["ok.mjs", "exits.mjs", "broken.mjs"],
    run,
    batch: 3,
    manifest: allManaged("ok.mjs", "exits.mjs", "broken.mjs"),
  });
  assert.deepEqual(
    res.failures.map((f) => f.path),
    ["exits.mjs", "broken.mjs"],
  );
  assert.match(res.failures[0].message, /exited during import/);
  assert.match(res.failures[1].message, /does not provide an export/);
});

function exitFixture(t) {
  const root = makeTempDir("pd-smoke-exit-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, ".playdreams", "scripts");
  mkdirSync(scripts, { recursive: true });
  const write = (name, text) => writeFileSync(join(scripts, name), text);
  write("a.mjs", "export const a = 1;\n");
  write("b.mjs", 'import { a } from "./a.mjs";\nexport const b = a;\n');
  write("c.mjs", "export const c = 3;\n");
  const targets = ["a.mjs", "b.mjs", "c.mjs"].map((f) => `.playdreams/scripts/${f}`);
  return { root, write, targets, manifest: { managed: { files: targets } } };
}

test("REAL FS: a module exiting 0 at import is reported, and a later failure still is", (t) => {
  const { root, write, targets, manifest } = exitFixture(t);
  write("b.mjs", "process.exit(0);\n");
  write("c.mjs", 'import { gone } from "./a.mjs";\nexport const c = gone;\n');
  const res = smokeImport(root, { targets, manifest, batch: 40 });
  assert.deepEqual(
    res.failures.map((f) => f.path),
    [".playdreams/scripts/b.mjs", ".playdreams/scripts/c.mjs"],
  );
  assert.match(res.failures[0].message, /exited during import/);
  assert.match(res.failures[1].message, /gone/);
});

test("REAL FS: a clean batch prints the sentinel and passes", (t) => {
  const { root, targets, manifest } = exitFixture(t);
  const res = smokeImport(root, { targets, manifest, batch: 40 });
  assert.deepEqual(res.failures, []);
  assert.equal(res.checked, 3);
});
