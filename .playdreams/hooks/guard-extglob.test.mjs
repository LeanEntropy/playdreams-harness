// Write and read guards vs bash extglob (`@(..)` `!(..)` `+(..)` `*(..)` `?(..)`) and zsh groups /
// glob qualifiers (`(a|b)`, `x(.)`): a paren group glued to a word is a glob, judged where it starts
// and failing closed, never cut off at the `(` (insight I165). Ordinary parentheses stay allowed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hasGlob } from "../scripts/lib/shell-copy-targets.mjs";
import { tokenize } from "../scripts/lib/shell-lex.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { commandTouchesSecret } from "./block-secret-reads.mjs";
import { decide as budget } from "./budget-guard.mjs";
import { decide as compat } from "./compat-policy-guard.mjs";
import { globToRegex, operandReachesKeyFile } from "./lib/key-path-glob.mjs";

function project() {
  const cwd = makeTempDir("guard-extglob-");
  mkdirSync(join(cwd, ".playdreams"), { recursive: true });
  writeFileSync(join(cwd, ".playdreams", "config.json"), '{ "costLedger": {} }\n');
  return cwd;
}
const run = (d, cwd, command, tool = "Bash") =>
  d({ tool_name: tool, cwd, tool_input: { command } }, { platform: "linux" }).block;

test("the lexer keeps a glued paren group inside its word", () => {
  const words = (s) =>
    tokenize(s)
      .filter((t) => t.t === "word")
      .map((t) => t.v);
  assert.deepEqual(words("rm a/b-@(c|d).json"), ["rm", "a/b-@(c|d).json"]);
  assert.deepEqual(words("rm x.json(.)"), ["rm", "x.json(.)"]);
  // A subshell, a function definition and an array assignment are unchanged.
  assert.deepEqual(words("(cd x; rm y)"), ["cd", "x", "rm", "y"]);
  assert.deepEqual(words("f() { rm y; }"), ["f", "{", "rm", "y", "}"]);
  assert.deepEqual(words("a=(b c)"), ["a=", "b", "c"]);
});

test("hasGlob counts an unquoted paren group, never a quoted one", () => {
  const globsOf = (c) => shellWriteTargets(c).globs;
  for (const p of ["a/@(b).json", "a/!(b)", "a/+(b)", "x.json(.)", "a/(b|c)"])
    assert.equal(hasGlob(p, globsOf(`rm ${p}`)), true, p);
  assert.deepEqual(globsOf("rm a/@(b).json"), ["@(b)"]);
  assert.deepEqual(globsOf("rm 'a/@(b).json'"), []);
  assert.equal(hasGlob("a/@(b).json"), false, "no unquoted group seen");
  assert.equal(hasGlob("a/b.json"), false);
});

test("compat-policy-guard: extglob and zsh spellings of a protected file are denied", () => {
  const cwd = project();
  const k = ["compat", "keys"];
  for (const c of [
    `rm .playdreams/${k[0]}-@(${k[1]}).json`,
    `cp x .playdreams/${k[0]}-!(zz).json`,
    `rm .playdreams/${k[0]}-+(k)eys.json`,
    `rm .playdreams/${k[0]}-*(${k[1]}).json`,
    `rm .playdreams/tool-compat.?(sig.)json`,
    `rm .playdreams/${k[0]}-${k[1]}.json(.)`,
    `rm .playdreams/@(${k[0]})-${k[1]}.json`,
  ]) {
    assert.equal(run(compat, cwd, c), true, c);
    assert.equal(run(compat, cwd, c, "PowerShell"), true, `PowerShell ${c}`);
  }
});

test("budget-guard: extglob and zsh spellings of .playdreams/config.json are denied", () => {
  const cwd = project();
  for (const c of [
    "rm .playdreams/conf@(ig).json",
    "rm .playdreams/config.@(json)",
    "rm .playdreams/!(x).json",
    "echo {} > .playdreams/conf+(i)g.json",
    "rm .playdreams/config.json(.)",
    "cd .playdreams && rm conf@(ig).json",
  ])
    assert.equal(run(budget, cwd, c), true, c);
});

test("ordinary parentheses are not a false positive", () => {
  const cwd = project();
  for (const c of [
    'node -e "f()"',
    "node -e 'console.log((1))'",
    "(cd docs && ls)",
    "git commit -m 'fix(scope): x' -- a.mjs",
    "rm 'docs/Screenshot (1).png'",
    "rm dist/@(a|b).js",
    "rm docs/x(.)",
    "f() { echo hi; }",
    "echo $(date) > notes/log.txt",
    "gh pr create --title 'feat(x): y'",
    'node -pe "Math.max(1,2)"',
    "curl -d 'f(x)' https://example.com",
    "node harness-dev/scripts/test-run.mjs --grep 'guard(x)'",
    "rm 'Screenshot (1).png'",
  ]) {
    assert.equal(run(compat, cwd, c), false, `compat ${c}`);
    assert.equal(run(budget, cwd, c), false, `budget ${c}`);
  }
});

test("key-path glob: a paren group is a glob and matches as a superset", () => {
  const o = { platform: "linux" };
  assert.equal(globToRegex("/a/pd-@(key).json", o).test("/a/pd-key.json"), true);
  assert.equal(globToRegex("/a/pd-!(x).json", o).test("/a/pd-key.json"), true);
  assert.equal(globToRegex("/a/pd-key.json(.)", o).test("/a/pd-key.json"), true);
  assert.equal(globToRegex("/a/(pd|x)-key.json", o).test("/a/pd-key.json"), true);
  const opts = { platform: "linux", home: "/home/a", cwd: "/w", env: {} };
  assert.equal(operandReachesKeyFile("~/.playdreams/auth/pd-@(key).json", opts), true);
  assert.equal(operandReachesKeyFile("~/.playdreams/@(auth)", opts), true);
  assert.equal(operandReachesKeyFile("/w/docs/@(a|b).md", opts), false);
});

test("block-secret-reads: an extglob or qualifier on a secret is a read of it", () => {
  for (const c of [
    "cat .env(.)",
    "cat .env@(.local)",
    "cat .env.!(x)",
    "cat ~/.playdreams/auth/pd-@(key).json",
  ])
    assert.equal(commandTouchesSecret(c, { cwd: "/w" }), true, c);
  for (const c of ['node -e "f()"', "cat docs/@(a|b).md", "cat 'notes (1).txt'"])
    assert.equal(commandTouchesSecret(c, { cwd: "/w" }), false, c);
});
