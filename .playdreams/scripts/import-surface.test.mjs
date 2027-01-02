import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  collectSites,
  dynamicImportSites,
  exportedNames,
  isLocalSpec,
  isScannable,
  runCheck,
  surfaceProblems,
} from "./import-surface.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function tree(files) {
  const dir = makeTempDir("import-surface-");
  for (const [name, body] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, body);
  }
  return dir;
}

test("dynamicImportSites finds the destructuring shape a static import would have caught", () => {
  const sites = dynamicImportSites(
    [
      'const { a, b } = await import("./m.mjs");',
      'let { c: renamed } = await import("../up/n.mjs");',
      'const whole = await import("./o.mjs");',
      '// const { commented } = await import("./p.mjs");',
    ].join("\n"),
  );
  assert.deepEqual(
    sites.map((s) => [s.spec, s.names]),
    [
      ["./m.mjs", ["a", "b"]],
      ["../up/n.mjs", ["c"]],
    ],
    "namespace imports have no name to check; a commented-out site is not a site; a rename reports the SOURCE name",
  );
  assert.equal(sites[0].line, 1);
});

test("FIRES: a name destructured out of a module that does not export it is a defect", () => {
  const dir = tree({
    "mod.mjs": "export function extractArgs() {}\n",
    "consumer.mjs":
      'async function main() {\n  const { extractArgs, extractWindowFrames } = await import("./mod.mjs");\n  return [extractArgs, extractWindowFrames];\n}\n',
  });
  const { v, problems } = runCheck([dir], { root: dir });
  assert.equal(v.status, "fail");
  assert.equal(problems.length, 1);
  assert.equal(problems[0].name, "extractWindowFrames");
  assert.match(problems[0].reason, /does not export it/);
  assert.equal(v.checked, 2, "the verdict rests on the names it actually resolved");
  assert.equal(v.of, 2);
});

test("PASSES once the module exports the name — the same tree, one line added", () => {
  const dir = tree({
    "mod.mjs": "export function extractArgs() {}\nexport function extractWindowFrames() {}\n",
    "consumer.mjs":
      'async function main() {\n  const { extractArgs, extractWindowFrames } = await import("./mod.mjs");\n  return [extractArgs, extractWindowFrames];\n}\n',
  });
  const { v, problems } = runCheck([dir], { root: dir });
  assert.equal(v.status, "pass");
  assert.deepEqual(problems, []);
});

test("a local specifier that resolves to nothing is a defect, not a silent skip", () => {
  const dir = tree({
    "consumer.mjs": 'const { thing } = await import("./gone.mjs");\nexport default thing;\n',
  });
  const { problems } = runCheck([dir], { root: dir });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].name, null);
  assert.match(problems[0].reason, /does not resolve to a file/);
});

test("bare and package specifiers are OUT OF POPULATION, never a pass over them", () => {
  assert.equal(isLocalSpec("./m.mjs"), true);
  assert.equal(isLocalSpec("../m.mjs"), true);
  assert.equal(isLocalSpec("node:fs"), false);
  assert.equal(isLocalSpec("playwright"), false);
  const dir = tree({
    "consumer.mjs":
      'const { readFileSync } = await import("node:fs");\nexport default readFileSync;\n',
  });
  assert.deepEqual(collectSites([dir]), [], "a package surface is not ours to read");
  assert.equal(runCheck([dir], { root: dir }).v.status, "unverifiable");
});

test("an empty tree is UNVERIFIABLE, never a vacuous pass", () => {
  const dir = tree({ "readme.txt": "no modules here\n" });
  const v = runCheck([dir], { root: dir }).v;
  assert.equal(v.status, "unverifiable");
  assert.equal(v.checked, 0);
  assert.match(v.reason, /examined nothing/);
});

test("exportedNames is not swallowed by a `/*` inside a string or regex literal", () => {
  const dir = tree({
    "m.mjs": [
      'const glob = "**/*.png";',
      "const re = /a\\/*b/;",
      "export function afterTheTrap() {}",
      "export const ALSO = 1;",
      "export { afterTheTrap as aliased };",
      "export default afterTheTrap;",
    ].join("\n"),
  });
  const names = exportedNames(join(dir, "m.mjs"));
  assert.ok(names.has("afterTheTrap"), "a `/*` inside a literal must not eat the rest of the file");
  assert.ok(names.has("ALSO"));
  assert.ok(names.has("aliased"));
  assert.ok(names.has("default"));
});

test("exportedNames follows `export * from` one hop", () => {
  const dir = tree({
    "leaf.mjs": "export const LEAF = 1;\n",
    "barrel.mjs": 'export * from "./leaf.mjs";\nexport const OWN = 2;\n',
  });
  const names = exportedNames(join(dir, "barrel.mjs"));
  assert.ok(names.has("LEAF") && names.has("OWN"));
});

test("test files are out of the population — the suite already load-checks their imports", () => {
  assert.equal(isScannable("footage-quality.mjs"), true);
  assert.equal(isScannable("footage-quality.test.mjs"), false);
  assert.equal(isScannable("notes.md"), false);
});

test("surfaceProblems is pure — it decides from the resolver it is handed", () => {
  const sites = [{ file: "/x/a.mjs", spec: "./b.mjs", names: ["ok", "missing"], line: 3 }];
  const problems = surfaceProblems(sites, () => new Set(["ok"]));
  assert.equal(problems.length, 1);
  assert.equal(problems[0].name, "missing");
  assert.deepEqual(
    surfaceProblems(sites, () => new Set(["ok", "missing"])),
    [],
  );
});

// THE REGRESSION. `footage-quality.mjs` destructures `extractWindowFrames` out of
// `jen-frames-ffmpeg.mjs` in its CLI main block. The module did not export it, so the CLI threw
// on every run while the whole suite stayed green — a dynamic import is not load-checked.
test("the shipped tree has no dynamic import naming an export that does not exist", () => {
  const root = process.cwd();
  const { v, problems } = runCheck(
    [join(root, ".playdreams", "scripts"), join(root, ".playdreams", "hooks")],
    {
      root,
    },
  );
  assert.deepEqual(
    problems.map((p) => `${p.file}:${p.line} ${p.reason}`),
    [],
  );
  assert.equal(v.status, "pass");
  assert.ok(v.checked > 0 && v.checked === v.of, "the pass carries its denominator");
});
