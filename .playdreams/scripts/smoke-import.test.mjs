// @policy-exempt: unit test of smoke-import
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  isManagedModule,
  moduleAppliesTo,
  moduleEngine,
  SMOKE_DONE,
  SMOKE_IMPORT_ENGINE_MODULES,
  smokeImport,
  smokeImportTargets,
} from "./smoke-import.mjs";

const dirent = (name, isDirectory = false) => ({ name, isDirectory: () => isDirectory });
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("smokeImportTargets collects shipped .mjs and skips test files", () => {
  const tree = {
    ".playdreams/scripts": [dirent("a.mjs"), dirent("a.test.mjs"), dirent("figma", true)],
    ".playdreams/scripts/figma": [dirent("b.mjs")],
    ".playdreams/hooks": [dirent("h.mjs"), dirent("notes.md")],
  };
  const rel = (abs) => abs.replaceAll("\\", "/").replace("/root/", "");
  const targets = smokeImportTargets("/root", {
    readdir: (abs) => tree[rel(abs)] ?? [],
    exists: (abs) => rel(abs) in tree,
    engine: "godot",
  });
  assert.deepEqual(targets, [
    ".playdreams/hooks/h.mjs",
    ".playdreams/scripts/a.mjs",
    ".playdreams/scripts/figma/b.mjs",
  ]);
});

// The unit tests below stand in for a project whose manifest manages every listed target.
const allManaged = (...files) => ({ managed: { files } });

test("a healthy tree reports zero failures", () => {
  const res = smokeImport("/root", {
    targets: ["a.mjs", "b.mjs"],
    run: () => SMOKE_DONE,
    manifest: allManaged("a.mjs", "b.mjs"),
  });
  assert.deepEqual(res.failures, []);
  assert.equal(res.checked, 2);
});

test("a failing batch is retried per-module so the report names the real culprit", () => {
  // The batching exists because one child process per module over ~180 modules is minutes of
  // spawn overhead on Windows. It must not cost accuracy: a bad batch is re-run one at a time.
  const seen = [];
  const run = (code) => {
    seen.push(code);
    if (code.includes("bad.mjs")) {
      const e = new Error("Command failed");
      e.stderr = "Error [ERR_MODULE_NOT_FOUND]: Cannot find package './gone.mjs'";
      throw e;
    }
    return SMOKE_DONE;
  };
  const res = smokeImport("/root", {
    targets: ["ok.mjs", "bad.mjs", "fine.mjs"],
    run,
    batch: 3,
    manifest: allManaged("ok.mjs", "bad.mjs", "fine.mjs"),
  });
  assert.equal(res.failures.length, 1, "only the broken module is blamed");
  assert.equal(res.failures[0].path, "bad.mjs");
  assert.match(res.failures[0].message, /ERR_MODULE_NOT_FOUND/, "with the useful stderr line");
  assert.equal(seen.length, 4, "one batch attempt, then one retry per module in it");
});

test("every module is checked even when several batches fail", () => {
  const run = (code) => {
    if (code.includes("bad")) throw new Error("boom");
    return SMOKE_DONE;
  };
  const res = smokeImport("/root", {
    targets: ["bad1.mjs", "ok.mjs", "bad2.mjs"],
    run,
    batch: 1,
    manifest: allManaged("bad1.mjs", "ok.mjs", "bad2.mjs"),
  });
  assert.deepEqual(
    res.failures.map((f) => f.path),
    ["bad1.mjs", "bad2.mjs"],
  );
});

// --- engine awareness: a Godot-only module is not imported in a Unity project ---

test("moduleEngine: structural engine dirs win; the curated list covers the flat dirs", () => {
  assert.equal(moduleEngine(".playdreams/scripts/godot/anything.mjs"), "godot");
  assert.equal(moduleEngine(".playdreams/engines/web/mcp-wrap/x.mjs"), "web");
  assert.equal(moduleEngine(".playdreams/engines/unity/x.mjs"), "unity");
  assert.equal(moduleEngine(".playdreams/scripts/run-smoke.mjs"), "godot");
  assert.equal(moduleEngine(".playdreams/hooks/validate-gdscript.mjs"), "godot");
  assert.equal(moduleEngine(".playdreams/scripts/run-web-smoke.mjs"), "web");
  assert.equal(moduleEngine(".playdreams/scripts/emit-unity-ugui.mjs"), "unity");
  // The neutral core is the overwhelming majority and is never tagged.
  assert.equal(moduleEngine(".playdreams/scripts/scope-state.mjs"), null);
  assert.equal(
    moduleEngine(".playdreams/scripts/jen-fetch-web.mjs"),
    null,
    "fetches CC0 art over the web — engine-neutral despite the name",
  );
  assert.equal(moduleEngine(".playdreams\\scripts\\run-smoke.mjs"), "godot", "windows sep input");
});

test("moduleAppliesTo: owner match only, and unknown engine fails CLOSED", () => {
  assert.equal(moduleAppliesTo(".playdreams/scripts/run-smoke.mjs", "godot"), true);
  assert.equal(moduleAppliesTo(".playdreams/scripts/run-smoke.mjs", "unity"), false);
  assert.equal(moduleAppliesTo(".playdreams/scripts/run-smoke.mjs", null), false);
  assert.equal(moduleAppliesTo(".playdreams/scripts/scope-state.mjs", null), true);
});

test("smokeImportTargets: a Unity project drops godot+web modules, keeps its own and the core", () => {
  const tree = {
    ".playdreams/scripts": [
      dirent("scope-state.mjs"),
      dirent("run-smoke.mjs"),
      dirent("run-web-smoke.mjs"),
      dirent("emit-unity-ugui.mjs"),
    ],
    ".playdreams/hooks": [dirent("validate-gdscript.mjs"), dirent("hook-io.mjs")],
  };
  const rel = (abs) => abs.replaceAll("\\", "/").replace("/root/", "");
  const targets = (engine) =>
    smokeImportTargets("/root", {
      readdir: (abs) => tree[rel(abs)] ?? [],
      exists: (abs) => rel(abs) in tree,
      engine,
    });
  assert.deepEqual(targets("unity"), [
    ".playdreams/hooks/hook-io.mjs",
    ".playdreams/scripts/emit-unity-ugui.mjs",
    ".playdreams/scripts/scope-state.mjs",
  ]);
  assert.deepEqual(targets("godot"), [
    ".playdreams/hooks/hook-io.mjs",
    ".playdreams/hooks/validate-gdscript.mjs",
    ".playdreams/scripts/run-smoke.mjs",
    ".playdreams/scripts/scope-state.mjs",
  ]);
  assert.deepEqual(targets("web"), [
    ".playdreams/hooks/hook-io.mjs",
    ".playdreams/scripts/run-web-smoke.mjs",
    ".playdreams/scripts/scope-state.mjs",
  ]);
  assert.deepEqual(
    targets(null),
    [".playdreams/hooks/hook-io.mjs", ".playdreams/scripts/scope-state.mjs"],
    "unknown engine checks the neutral core only",
  );
});

test("every curated engine-owned module actually ships in this harness", () => {
  // A rename that leaves a stale entry behind would silently stop filtering it.
  for (const p of SMOKE_IMPORT_ENGINE_MODULES.keys())
    assert.ok(existsSync(join(REPO_ROOT, p)), `${p} is listed but not present`);
});

// --- managed vs project-authored: only the harness's own modules are ever EXECUTED ---

test("isManagedModule: manifest files and directories count; excludes and unknowns do not", () => {
  const manifest = {
    managed: {
      files: [".playdreams/scripts/a.mjs"],
      directories: [".playdreams/engines/"],
      excludeDirectories: [".playdreams/engines/web/old/"],
    },
  };
  assert.equal(isManagedModule(".playdreams/scripts/a.mjs", manifest), true);
  assert.equal(isManagedModule(".playdreams\\scripts\\a.mjs", manifest), true, "windows sep");
  assert.equal(isManagedModule(".playdreams/engines/web/x.mjs", manifest), true);
  assert.equal(isManagedModule(".playdreams/engines/web/old/x.mjs", manifest), false);
  assert.equal(isManagedModule(".playdreams/scripts/curate-levels.mjs", manifest), false);
  assert.equal(isManagedModule(".playdreams/scripts/a.mjs", null), false, "no manifest: none");
});

test("a project-authored module is only parse-checked, never imported", () => {
  const imported = [];
  const parsed = [];
  const res = smokeImport("/root", {
    targets: ["ours.mjs", "theirs.mjs"],
    run: (code) => imported.push(code),
    check: (p) => parsed.push(p),
    manifest: allManaged("ours.mjs"),
  });
  assert.ok(!imported.some((c) => c.includes("theirs.mjs")), "theirs.mjs is never imported");
  assert.ok(
    imported.some((c) => c.includes("ours.mjs")),
    "ours.mjs still is",
  );
  assert.deepEqual(parsed, ["theirs.mjs"]);
  assert.equal(res.checked, 2);
  assert.equal(res.parseOnly, 1);
});

// The incident: a project's own level-curation script in .playdreams/scripts/ ran its top-level
// code (headless Godot, 60 rewritten level files) because the updater imported it.
function fixture(t) {
  const root = makeTempDir("pd-smoke-import-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, ".playdreams", "scripts");
  mkdirSync(scripts, { recursive: true });
  const marker = join(root, "SIDE-EFFECT-RAN");
  const write = (name, text) => writeFileSync(join(scripts, name), text);
  write("helper.mjs", "export const value = 1;\n");
  write("uses-helper.mjs", 'import { value } from "./helper.mjs";\nexport const v = value;\n');
  write(
    "curate-levels.mjs",
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`,
  );
  const files = [".playdreams/scripts/helper.mjs", ".playdreams/scripts/uses-helper.mjs"];
  writeFileSync(
    join(root, ".playdreams", "template-manifest.json"),
    JSON.stringify({ managed: { files } }),
  );
  return { root, marker, write };
}

test("REAL FS: an unguarded project script never runs; managed scripts still pass", (t) => {
  const { root, marker } = fixture(t);
  const res = smokeImport(root, { engine: null }); // the updater's call, engine pinned
  assert.equal(existsSync(marker), false, "the project script's top-level code must not run");
  assert.deepEqual(res.failures, []);
  assert.equal(res.checked, 3);
  assert.equal(res.parseOnly, 1, "the project script got the parse-only check");
});

test("REAL FS: a broken managed script still fails the check", (t) => {
  const { root, marker, write } = fixture(t);
  write("uses-helper.mjs", 'import { gone } from "./helper.mjs";\nexport const v = gone;\n');
  const res = smokeImport(root, { engine: null });
  assert.deepEqual(
    res.failures.map((f) => f.path),
    [".playdreams/scripts/uses-helper.mjs"],
  );
  assert.match(res.failures[0].message, /gone/);
  assert.equal(existsSync(marker), false);
});

test("REAL FS: a project script's syntax error is reported apart, still without running", (t) => {
  const { root, marker, write } = fixture(t);
  write("solve-layouts.mjs", "export const = ;\n");
  const res = smokeImport(root, { engine: null });
  assert.deepEqual(res.failures, [], "a project file never counts as a harness failure");
  assert.deepEqual(
    res.projectFailures.map((f) => f.path),
    [".playdreams/scripts/solve-layouts.mjs"],
  );
  assert.equal(existsSync(marker), false);
});

test("REAL FS: no manifest means nothing is executed", (t) => {
  const { root, marker } = fixture(t);
  rmSync(join(root, ".playdreams", "template-manifest.json"));
  const res = smokeImport(root, { engine: null });
  assert.equal(existsSync(marker), false);
  assert.equal(res.parseOnly, res.checked);
});
