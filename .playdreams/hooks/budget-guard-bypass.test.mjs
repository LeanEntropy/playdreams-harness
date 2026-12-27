// budget-guard security reviews 7-9: writing readers, robocopy/xcopy operands, tree copies and
// globbed targets cannot reach the project's spend limits (the guard's fixtures: budget-guard.test).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { decide } from "./budget-guard.mjs";

const TEXT = `{
  "mode": "cli",
  "costLedger": {
    "monthlyBudgetUsd": 10,
    "perRunUsd": 5
  }
}
`;
function project() {
  const cwd = makeTempDir("budget-guard-");
  mkdirSync(join(cwd, ".playdreams"), { recursive: true });
  writeFileSync(join(cwd, ".playdreams", "config.json"), TEXT);
  return cwd;
}
const shell = (cwd, command, tool = "Bash") =>
  decide({ tool_name: tool, cwd, tool_input: { command } });

test("security review 7: a reader's output flag or scriptblock cannot write config.json", () => {
  const cwd = project();
  for (const c of [
    "base64 -d x -o .playdreams/config.json",
    "base64 --output=.playdreams/config.json x",
    "xxd -r dump.hex .playdreams/config.json",
    "less -o .playdreams/config.json x",
    "less --log-file=.playdreams/config.json x",
    "gc x | Where-Object { Set-Content .playdreams/config.json '{}' }",
  ])
    assert.equal(shell(cwd, c).block, true, c);
  for (const c of [
    "base64 .playdreams/config.json",
    "xxd .playdreams/config.json | head",
    "less -N .playdreams/config.json",
    "Get-Content .playdreams/config.json | ConvertFrom-Json",
  ])
    assert.equal(shell(cwd, c).block, false, c);
});

test("security review 8: robocopy/xcopy operands and tree copies landing in .playdreams", () => {
  const cwd = project();
  for (const c of [
    "robocopy C:/x .playdreams config.json",
    "robocopy C:/x .playdreams config.json /R:1 /W:1",
    "robocopy snap . config.json /S",
    "cp -r /tmp/snap/.playdreams .",
    "cp -r snap/. .playdreams/",
    "robocopy snap .playdreams",
    "robocopy snap . /E",
    "xcopy snap .playdreams /E /I /Y",
    "rsync -a snap/ .",
    "cp x .playdreams/*.json",
  ])
    for (const tool of ["Bash", "PowerShell"]) assert.equal(shell(cwd, c, tool).block, true, c);
  for (const c of [
    "cp -r src dist",
    "cp -r .playdreams /tmp/backup",
    "cp -r .playdreams/skills /tmp/skills",
    "robocopy build dist /E",
    "robocopy C:/x D:/y a.png /LOG:C:/tmp/log.txt",
    "xcopy src dist /E /I",
    // a globbed SUSPECT passes when its literal prefix cannot reach .playdreams
    "node --test .playdreams/scripts/lib/*.test.mjs",
  ])
    assert.equal(shell(cwd, c).block, false, c);
  // A globbed write target whose literal prefix is elsewhere is an ordinary path (review 14.5).
  assert.equal(shell(cwd, "robocopy C:/x D:/y *.png").block, false);
  for (const c of ["find . -name 'conf*' | xargs truncate -s 0", "./fix.sh .playdreams/*"])
    assert.equal(shell(cwd, c).block, true, c);
});

test("security review 9: the root resolved, robocopy moves, and glob brackets fail closed", () => {
  const cwd = project();
  for (const c of [
    // 1. the repo root in any spelling, a variable, a cd-relative dest
    "cp -r snap/.playdreams ./",
    "cp -r snap/. ./",
    'cp -r x "$PWD"',
    `cp -r snap/. ${cwd}`,
    `cp -r snap/. ${cwd.toUpperCase()}/`,
    "cd sub && cp -r snap/. ..",
    // 2. robocopy /MOV and /MOVE delete the source
    "robocopy .playdreams D:/x config.json /MOV",
    "robocopy .playdreams D:/x /MOVE",
    // 3. bracket / brace globs and every segment
    "cp x .playdreams/[!x]onfig.json",
    "cp x .playdreams/[^x]onfig.json",
    "cp x .playdreams/{config,x}.json",
    "cp x .playd*/conf*",
    "cp x .play[d]reams/config.json",
    "cp x ./**",
    // 10. any glob or brace metacharacter fails closed: no glob is parsed
    "cp x {.playdreams/config.json,y}",
    "cp x .playdreams/[]x]",
    "cp x .playdreams/[!]x]",
    "cp -r /tmp/snap/.playd* .",
    "cp -rT snap .",
    "cp -a --no-target-directory snap .playdreams",
  ])
    assert.equal(shell(cwd, c).block, true, c);
  for (const c of [
    "cp -r src .",
    "cd /opt/elsewhere && cp -r snap/. .", // not /tmp: on POSIX that is a parent of this project
    "mv notes.md .playdreams/",
    "robocopy .playdreams D:/x notes.md",
    "cp -rT snap dist",
  ])
    assert.equal(shell(cwd, c).block, false, c);
});

test("security review 10: abbreviated GNU long options on cp cannot hide the destination", () => {
  const cwd = project();
  for (const c of [
    "cp -r --no-t snap .",
    "cp -r --no-target snap .playdreams",
    "cp --t=.playdreams config.json",
    "cp --targ .playdreams config.json",
    "cp --frobnicate x .playdreams/config.json",
  ])
    assert.equal(shell(cwd, c).block, true, c);
  assert.equal(shell(cwd, "cp --force a b").block, false);
});

test("security review 11: cp short clusters carrying -t name the target directory", () => {
  const cwd = project();
  for (const c of [
    "cp -rt .playdreams config.json",
    "cp -rt.playdreams config.json",
    "cp -at .playdreams config.json",
    "cp -rTv snap .",
  ])
    assert.equal(shell(cwd, c).block, true, c);
  assert.equal(shell(cwd, "cp -rt dist config.json").block, false);
});

test("security review 12: cp / mv as PowerShell aliases cannot hide the destination", () => {
  const cwd = project();
  for (const c of [
    "cp -Path a .playdreams/config.json",
    "mv -LiteralPath a .playdreams/config.json",
    "cp -Destination .playdreams/config.json a",
    "cp -dest:.playdreams/config.json a",
  ])
    for (const tool of ["Bash", "PowerShell"]) assert.equal(shell(cwd, c, tool).block, true, c);
});

test("security review 13: a word both PowerShell and GNU accept takes both readings", async () => {
  const { shellWriteTargets } = await import("../scripts/lib/shell-write-targets.mjs");
  const cwd = project();
  for (const c of ["cp -dt .playdreams config.json", "cp -pat .playdreams config.json"])
    for (const tool of ["Bash", "PowerShell"]) assert.equal(shell(cwd, c, tool).block, true, c);
  const r = shellWriteTargets("cp -pa a .playdreams/x"); // -Path a, or GNU -p -a
  assert.equal(r.uncertain, true);
  assert.ok(r.targets.includes(".playdreams/x/a"));
  const d = shellWriteTargets("cp -Path a -Destination dist"); // GNU -P -a -t h is the other read
  assert.ok(d.targets.includes("dist/a") && d.uncertain);
});
