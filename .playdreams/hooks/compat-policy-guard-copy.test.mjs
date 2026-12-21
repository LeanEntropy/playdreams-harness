// compat-policy-guard security review 14 (gpt-6.1-sol): copy forms that reach the signed files
// through their directory, and globbed write targets judged by where their literal prefix starts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./compat-policy-guard.mjs";

const sh = (tool, command, cwd = "/repo") =>
  decide({ tool_name: tool, cwd, tool_input: { command } }, { platform: "linux" }).block;

test("review 14.1: a nested shell's cd does not re-anchor the outer tree copy", () => {
  for (const c of ["bash -c 'cd /tmp'; cp -a snap/. .", "sh -c 'cd /tmp'; cp -r x/. .playdreams"])
    assert.equal(sh("Bash", c), true, c);
  assert.equal(sh("Bash", "bash -c 'cd /tmp && cp -a snap/. .'"), false);
});

test("review 14.2: a nonrecursive xcopy of a directory still merges into its destination", () => {
  for (const c of ["xcopy snap .playdreams /Y", "xcopy snap harness-dev/compat", "xcopy snap ."])
    for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  assert.equal(sh("Bash", "xcopy snap dist /Y"), false);
});

test("review 14.3: an explicit PowerShell -Recurse value keeps the tree copy", () => {
  for (const c of [
    "Copy-Item snap/.playdreams . -Recurse:$true",
    "Copy-Item snap/compat harness-dev -Recurse:$true",
    "Copy-Item snap/.playdreams . -Recurse",
  ])
    assert.equal(sh("PowerShell", c), true, c);
  assert.equal(sh("PowerShell", "Copy-Item snap/.playdreams . -Recurse:$false"), false);
});

test("review 14.5: a globbed write target hits only where its literal prefix starts", () => {
  const denied = [
    "rm *",
    "rm ./*/compat-keys.json",
    "cp x .playdreams/*",
    "cp x .pl*/compat-keys.json",
    'cp x "$D"/*',
    "cd .. && rm */*",
    "rm harness-dev/compat/*",
    "rm harness-dev/*/x",
    "cp -r snap/. *",
  ];
  for (const c of denied) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  for (const c of ["rm dist/*.js", "cp a build/*.png", "cd dist && rm *.map"])
    assert.equal(sh("Bash", c), false, c);
});

test("review 14.6: a glob segment that can climb or name the file hits, whatever the prefix", () => {
  const denied = [
    "cp x dist/.*/.playdreams/compat-keys.json",
    "rm dist/{..,a}/.playdreams/compat-keys.json",
    "rm dist/*/../.playdreams/*",
    "cp x dist/.*/.*/compat-keys.json",
    "rm dist/[.]playdreams/x",
    "rm dist/{.,x}{.,y}/.playdreams/compat-keys.json",
    "cp x {.,}playdreams/compat-keys.json",
    "rm dist/{a,b}.txt",
  ];
  for (const c of denied) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  const passed = ["rm dist/*.js", "rm out/x?.log", "rm -rf dist/*", "cp -r snap/. dist/*"];
  for (const c of passed) assert.equal(sh("Bash", c), false, c);
});

test("review 14.7: the test builtin's [ ] [[ ]] tokens and operands are never paths", () => {
  for (const c of ["until [ -s /tmp/x ]; do sleep 2; done", "[[ -f a && -f b ]] && echo ok"])
    assert.equal(sh("Bash", c), false, c);
});
