import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { releaseWithTests, runTests, settleTests, testsOf, tryAnswers } from "./update-tests.mjs";

const at = (n) => `.playdreams/scripts/${n}.mjs`;
const put = (root, rel, text) => {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), text);
};
const has = (root, rel) => fs.existsSync(join(root, rel));
const read = (root, rel) => fs.readFileSync(join(root, rel), "utf8");
const module = (v) => `export const v = ${v};\n`;
const check = (n, want, name = "holds") =>
  `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { v } from "./${n}.mjs";\ntest("${name}", () => assert.equal(v, ${want}));\n`;

function setup(names) {
  const [root, dir, stage] = ["root", "dir", "stage"].map((d) => makeTempDir(`update-tests-${d}-`));
  const managed = names.flatMap((n) => [at(n), at(`${n}.test`)]);
  return { root, dir, stage, managed };
}

test("a changed old test that fails is kept as .old; the new test comes beside a merged module", async () => {
  const s = setup(["merged", "stock", "fits", "alone"]);
  // merged: old test wants 1, the project joined to 3, the new version is 2 and its test wants 2.
  put(s.root, at("merged"), module(1));
  put(s.dir, at("merged"), module(3));
  put(s.stage, at("merged"), module(2));
  put(s.dir, at("merged.test"), check("merged", 1));
  put(s.stage, at("merged.test"), check("merged", 2));
  // stock: the project's own test of an unchanged module fails. fits: it passes.
  for (const r of [s.dir, s.stage]) put(r, at("stock"), module(2));
  put(s.dir, at("stock.test"), check("stock", 1));
  for (const r of [s.dir, s.stage]) put(r, at("fits"), module(2));
  put(s.dir, at("fits.test"), check("fits", 2));
  // alone: merged now, but its new test can't run in a project at all.
  put(s.root, at("alone"), module(1));
  put(s.dir, at("alone"), module(3));
  put(s.stage, at("alone"), module(2));
  put(s.stage, at("alone.test"), 'import "./not-shipped.mjs";\n');

  const kept = ["merged.test", "stock.test", "fits.test"].map(at);
  const got = await settleTests({ ...s, stale: { removed: [], kept } });
  assert.equal(read(s.dir, at("merged.test")), check("merged", 2));
  assert.equal(read(s.dir, `${at("merged.test")}.old`), check("merged", 1), "nothing is lost");
  assert.ok(!has(s.dir, at("stock.test")) && has(s.dir, `${at("stock.test")}.old`));
  assert.ok(has(s.dir, at("fits.test")));
  assert.ok(!has(s.dir, at("alone.test")));
  assert.equal(read(s.dir, at("merged")), module(3), "the project's module is back");
  assert.deepEqual(Object.keys(got.installed), [at("merged.test")]);
  const text = got.lines.join("\n");
  assert.match(text, /2 old harness test file\(s\) with changes.*\.old/);
  assert.match(
    text,
    /fail only because of the project's own changes: merged\.test\.mjs \(1 of 1\)/,
  );
});

test("an unchanged old test of a customized module is replaced by the new one", async () => {
  const s = setup(["kept"]);
  for (const r of [s.root, s.dir]) put(r, at("kept"), `${module(2)}// ours\n`);
  put(s.stage, at("kept"), module(2));
  put(s.stage, at("kept.test"), check("kept", 2));
  const stale = { removed: [at("kept.test")], kept: [] };
  const { lines } = await settleTests({ ...s, stale });
  assert.ok(has(s.dir, at("kept.test")));
  assert.doesNotMatch(lines.join("\n"), /removed|fail/);
});

test("tests of the asked files run with the answers, and leave no trace", async () => {
  const s = setup(["asked"]);
  put(s.dir, at("asked"), module(3));
  put(s.stage, at("asked"), module(2));
  put(
    s.stage,
    at("asked.test"),
    check("asked", 2, "is two") + check("asked", 9, "live").split("\n")[3],
  );
  const lines = (await tryAnswers({ ...s, files: [at("asked")] })).join("\n");
  assert.match(lines, /0 pass, 2 fail/);
  assert.match(lines, /with these answers only: is two\n/);
  assert.match(lines, /1 fail in this project with the new version too/);
  assert.match(lines, /their choice/);
  assert.ok(!has(s.dir, at("asked.test")));
  assert.equal(read(s.dir, at("asked")), module(3));
});

test("a test belongs to the longest module name it starts with", () => {
  const managed = ["a", "a-b", "a.test", "a-x.test", "a-b.test", "a-b-y.test"].map(at);
  assert.deepEqual(testsOf([at("a")], managed), ["a.test", "a-x.test"].map(at));
});

test("the tests come from the fetched checkout, but not once a publisher key is pinned", () => {
  const { root: fetched, stage } = setup(["a"]);
  const manifest = ".playdreams/template-manifest.json";
  for (const r of [fetched, stage]) put(r, manifest, "{}");
  put(fetched, at("a.test"), "");
  assert.equal(releaseWithTests({ stage, fetched, signed: false }), fetched);
  assert.equal(releaseWithTests({ stage, fetched, signed: true }), stage);
  put(fetched, manifest, '{"templateVersion":"0"}');
  assert.equal(releaseWithTests({ stage, fetched, signed: false }), stage, "another version");
});

test("a test that hangs is stopped", async () => {
  const { dir } = setup(["slow"]);
  put(dir, at("slow.test"), "setInterval(() => {}, 1000);\n");
  const r = (await runTests(dir, [at("slow.test")], { fileMs: 1500 })).get(at("slow.test"));
  assert.deepEqual([r.ok, r.late], [false, true]);
});
