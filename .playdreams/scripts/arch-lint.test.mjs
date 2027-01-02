import assert from "node:assert/strict";
import { test } from "node:test";
import { lintVerdict } from "./arch-lint.mjs";

const exists = (set) => (p) => set.has(p.replace(/\\/g, "/"));

test("lintVerdict flags an unresolved preload path", () => {
  const files = [
    { path: "scripts/player.gd", content: 'const S = preload("res://missing/x.tscn")' },
  ];
  const v = lintVerdict(files, { projectDir: ".", existsFn: exists(new Set()) });
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "preload-path");
});

test("lintVerdict passes when the preload path resolves", () => {
  const files = [{ path: "scripts/player.gd", content: 'const S = preload("res://ok/x.tscn")' }];
  const v = lintVerdict(files, { projectDir: ".", existsFn: exists(new Set(["ok/x.tscn"])) });
  assert.equal(v.ok, true);
});

test("lintVerdict also resolves load() and flags only the missing one", () => {
  const files = [
    {
      path: "scripts/a.gd",
      content: 'var a = load("res://ok/x.tscn")\nvar b = preload("res://nope/y.gd")',
    },
  ];
  const v = lintVerdict(files, { projectDir: ".", existsFn: exists(new Set(["ok/x.tscn"])) });
  assert.equal(v.ok, false);
  assert.equal(v.violations.length, 1);
  assert.match(v.violations[0].message, /nope\/y\.gd/);
  assert.equal(v.violations[0].line, 2);
});

test("lintVerdict ignores preload()/load() inside a # comment", () => {
  const files = [
    {
      path: "scripts/a.gd",
      content:
        '# preload("res://gone.tscn")\nvar x = load("res://ok.tscn") # load("res://also-commented.tscn")',
    },
  ];
  const v = lintVerdict(files, { projectDir: ".", existsFn: exists(new Set(["ok.tscn"])) });
  assert.equal(v.ok, true);
  assert.equal(v.violations.length, 0);
});

test("lintVerdict reports file-size as advisory (does not break ok)", () => {
  const big = Array.from({ length: 301 }, () => "x").join("\n");
  const files = [{ path: "scripts/huge.gd", content: big }];
  const v = lintVerdict(files, { projectDir: ".", existsFn: exists(new Set()) });
  assert.equal(v.ok, true);
  assert.ok(v.violations.some((x) => x.rule === "file-size"));
});

test("a colour code in a string hides no preload() after it; a real comment still does", () => {
  const lint = (content) =>
    lintVerdict([{ path: "scripts/a.gd", content }], { projectDir: ".", existsFn: () => false }).ok;
  assert.equal(lint('var c = "#ff0000"; var s = preload("res://gone.tscn")'), false);
  assert.equal(lint('var c = "#ff0000" # preload("res://gone.tscn")'), true);
});
