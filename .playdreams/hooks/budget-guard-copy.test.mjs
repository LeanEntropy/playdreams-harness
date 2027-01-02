// budget-guard security review 14 (gpt-6.1-sol): copy forms that reach config.json through its
// directory, and globbed write targets judged by where their literal prefix starts.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { decide } from "./budget-guard.mjs";

function project() {
  const cwd = makeTempDir("budget-guard-");
  mkdirSync(join(cwd, ".playdreams"), { recursive: true });
  writeFileSync(join(cwd, ".playdreams", "config.json"), '{ "costLedger": { "perRunUsd": 5 } }\n');
  return cwd;
}
const shell = (cwd, command, tool = "Bash") =>
  decide({ tool_name: tool, cwd, tool_input: { command } });

test("review 14.1: a nested shell's cd does not re-anchor the outer tree copy", () => {
  const cwd = project();
  for (const c of [
    "bash -c 'cd /tmp'; cp -a snap/. .",
    "bash -c 'cd /tmp'; cp -r snap/. .playdreams",
    "pwsh -Command 'cd /tmp'; cp -r /x/.playdreams .",
  ])
    assert.equal(shell(cwd, c).block, true, c);
  // Not /tmp: on POSIX the temp project sits under it, so that copy could reach the project.
  assert.equal(shell(cwd, "bash -c 'cd /opt/elsewhere && cp -a snap/. .'").block, false);
});

test("review 14.2: a nonrecursive xcopy of a directory still merges into its destination", () => {
  const cwd = project();
  for (const c of ["xcopy snap .playdreams /Y", "xcopy snap .playdreams", "xcopy snap . /Y"])
    for (const tool of ["Bash", "PowerShell"]) assert.equal(shell(cwd, c, tool).block, true, c);
  for (const c of ["xcopy snap dist /Y", "xcopy a.txt D:/y /Y"])
    assert.equal(shell(cwd, c).block, false, c);
});

test("review 14.3: an explicit PowerShell -Recurse value keeps the tree copy", () => {
  const cwd = project();
  for (const c of [
    "Copy-Item snap/.playdreams . -Recurse:$true",
    "Copy-Item snap/.playdreams . -Rec:$true",
    "Copy-Item snap/.playdreams . -Recurse:$x",
    "Copy-Item snap/.playdreams . -Recurse",
    "cpi snap/. . -recurse:1",
  ])
    assert.equal(shell(cwd, c, "PowerShell").block, true, c);
  assert.equal(
    shell(cwd, "Copy-Item snap/.playdreams . -Recurse:$false", "PowerShell").block,
    false,
  );
});

test("review 14.5: a globbed write target hits only where its literal prefix starts", () => {
  const cwd = project();
  for (const c of [
    "rm *",
    "rm ./*/config.json",
    "cp x .playdreams/*",
    "cp x .pl*/config.json",
    'cp x "$D"/*',
    "cd .. && rm */*",
    "rm .playdreams/sub/*",
    "rm dist/*/../../.playdreams/config.json",
    "popd; rm dist/*.js",
    "cp -r snap/. *",
  ])
    assert.equal(shell(cwd, c).block, true, c);
  for (const c of [
    "rm dist/*.js",
    "cp a build/*.png",
    "cd dist && rm *.map",
    "Remove-Item build/*.tmp",
  ])
    assert.equal(shell(cwd, c).block, false, c);
});

test("review 14.6: a glob segment that can climb or name a dot dir hits, whatever the prefix", () => {
  const cwd = project();
  for (const c of [
    "cp x dist/.*/.playdreams/config.json",
    "rm dist/{..,a}/.playdreams/config.json",
    "rm dist/*/../.playdreams/*",
    "cp x dist/.*/.*/config.json",
    "rm dist/a/{b/../..,c}/x",
    "rm dist/[.]playdreams/x",
    "rm dist/.p*/config.json",
    "rm dist/{.,x}{.,y}/.playdreams/config.json",
    "cp x {.,}playdreams/config.json",
    "rm dist/{a,b}.txt",
    "cp -r snap/. dist/.*",
  ])
    assert.equal(shell(cwd, c).block, true, c);
  // `*`, `?`, `[...]` never match a leading `.`: no climb, no `.playdreams`
  for (const c of [
    "rm dist/*.js",
    "cp a build/*.png",
    "rm out/x?.log",
    "rm -rf dist/*",
    "cp -r snap/. dist/*",
    "rm dist/?/x",
    "rm dist/x/conf*",
  ])
    assert.equal(shell(cwd, c).block, false, c);
});

test("review 14.7: the test builtin's [ ] [[ ]] tokens and operands are never paths", () => {
  const cwd = project();
  for (const c of [
    "until [ -s /tmp/out.txt ]; do sleep 2; done",
    "if [ -f x ]; then echo y; fi",
    "[[ -f a && -f b ]] && echo ok",
    "test -s .playdreams/config.json && echo ok",
    "[ -f .playdreams/config.json ] || echo missing",
  ])
    assert.equal(shell(cwd, c).block, false, c);
  assert.equal(shell(cwd, "[ -f x ] && rm .playdreams/config.json").block, true);
});
