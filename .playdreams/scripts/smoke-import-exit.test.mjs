// smoke-import: a module that exits at import must not end its batch as a silent pass.
// Split from smoke-import.test.mjs to keep each file under the line cap.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "./lib/env-child.mjs";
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

// --- the helper that runs up to four groups at once ---

/** `bodies`: { name: source } written as managed modules; `log` collects what they note. */
function managedTree(t, bodies) {
  const root = makeTempDir("pd-smoke-groups-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, ".playdreams", "scripts");
  mkdirSync(scripts, { recursive: true });
  const log = join(root, "log.txt");
  writeFileSync(log, "");
  writeFileSync(
    join(root, "note.mjs"),
    `import { appendFileSync } from "node:fs";\nexport const note = (s) => appendFileSync(${JSON.stringify(log)}, s + "\\n");\n`,
  );
  for (const [name, text] of Object.entries(bodies)) writeFileSync(join(scripts, name), text);
  const targets = Object.keys(bodies).map((name) => `.playdreams/scripts/${name}`);
  const noted = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  return { root, noted, options: { targets, manifest: { managed: { files: targets } } } };
}
const NOTE = 'import { note } from "../../note.mjs";\n';
const nameOf = (i) => `m${String(i).padStart(2, "0")}.mjs`;
const failed = (res) => res.failures.map((f) => f.path.split("/").at(-1));

test("REAL FS: 90 modules, one throwing, one exiting, one never ending: each is named", (t) => {
  const bodies = {};
  for (let i = 0; i < 90; i++) bodies[nameOf(i)] = `${NOTE}note("${nameOf(i)}");\n`;
  bodies["m05.mjs"] = 'throw new Error("planted throw");\n';
  bodies["m20.mjs"] = "process.exit(0);\n";
  bodies["m50.mjs"] = "setInterval(() => {}, 1000);\nawait new Promise(() => {});\n";
  const { root, noted, options } = managedTree(t, bodies);
  const res = smokeImport(root, { ...options, timeoutMs: 5000 });
  assert.deepEqual(failed(res), ["m05.mjs", "m20.mjs", "m50.mjs"]);
  assert.match(res.failures[0].message, /planted throw/);
  assert.match(res.failures[1].message, /exited during import/);
  assert.match(res.failures[2].message, /ETIMEDOUT/);
  assert.equal(res.checked, 90);
  assert.equal(new Set(noted()).size, 87, "every healthy module was imported");
});

test("REAL FS: a helper that crashes, hangs or lies gives the same result as no helper", (t) => {
  const { root, options } = managedTree(t, {
    "a.mjs": "export const a = 1;\n",
    "b.mjs": 'import { gone } from "./a.mjs";\nexport const b = gone;\n',
    "c.mjs": "process.exit(0);\n",
  });
  // One module per group. "Today's way" is the caller-supplied `run`, which never uses the helper.
  const base = { ...options, batch: 1, timeoutMs: 5000 };
  const run = (code) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const expected = smokeImport(root, { ...base, run });
  assert.deepEqual(failed(expected), ["b.mjs", "c.mjs"]);
  assert.deepEqual(smokeImport(root, base), expected, "the real helper");
  for (const helper of [
    "process.exit(3);",
    'console.log("[true,true,true]"); process.exit(3);',
    'console.log("not json");',
    "console.log('null');",
    'console.log("[true,true]");',
    'console.log("[1,1,1]");',
    "",
    "setInterval(() => {}, 1000);",
  ])
    assert.deepEqual(smokeImport(root, { ...base, helper }), expected, `helper: ${helper}`);
});

test("REAL FS: groups run side by side, never more than four at once", (t) => {
  const bodies = {};
  for (let i = 0; i < 12; i++)
    bodies[nameOf(i)] =
      `${NOTE}note("start");\nawait new Promise((r) => setTimeout(r, 400));\nnote("end");\n`;
  const { root, noted, options } = managedTree(t, bodies);
  assert.deepEqual(smokeImport(root, { ...options, batch: 1 }).failures, []);
  let now = 0;
  let peak = 0;
  for (const line of noted()) {
    now += line === "start" ? 1 : -1;
    peak = Math.max(peak, now);
  }
  assert.equal(noted().length, 24, "each group ran once");
  assert.ok(peak <= 4, `${peak} at once`);
  if (availableParallelism() > 1) assert.ok(peak > 1, "the helper was used");
});
