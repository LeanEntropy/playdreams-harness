import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { markAsDevRepo } from "../scripts/lib/dev-repo.fixtures.test.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { ACTIVE_TRACK } from "../scripts/paths.mjs";
import { decide, jenIdentity } from "./art-record-guard.mjs";
import { dispatch } from "./pretool-dispatch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FV = ".playdreams/var/state/feature-verify.json";
const RUN_VERDICT =
  "node .playdreams/scripts/jen-verdict.mjs --verdict accepted --png C:/x/cap.png --feature f1";
const bash = (command, extra = {}) => ({ tool_name: "Bash", tool_input: { command }, ...extra });

// A project root whose session-global adoption marker says `track` (the /jen persona path).
function rootWithMarker(track) {
  const root = makeTempDir("pd-arg-");
  if (track) {
    mkdirSync(path.dirname(path.join(root, ACTIVE_TRACK)), { recursive: true });
    writeFileSync(path.join(root, ACTIVE_TRACK), JSON.stringify({ track }));
  }
  return root;
}

test("FORGERY e2e: a direct art-record write is denied for every identity, Jen included", () => {
  const art = JSON.stringify({ art: { verdict: "accepted", reviewer: "jen", uiDigest: "x" } });
  for (const agent_type of [undefined, "dev", "jen"]) {
    const write = { tool_name: "Write", tool_input: { file_path: FV, content: art }, agent_type };
    const r = dispatch(write);
    assert.equal(r.block, true, `Write as ${agent_type}`);
    assert.equal(r.gate, "art-record-guard");
    assert.match(r.message, /TOOL-AUTHORED/);
    const edit = { tool_name: "Edit", tool_input: { file_path: FV, new_string: art }, agent_type };
    assert.equal(dispatch(edit).block, true, `Edit as ${agent_type}`);
  }
  for (const command of [
    `echo '${art}' > ${FV}`,
    `Set-Content -Path ${FV} -Value x`,
    `cp /tmp/forged.json ${FV}`,
    `node -e "require('fs').writeFileSync('${FV}', '{}')"`,
    `node --input-type=module -e "import {writeVerifyRecord} from './.playdreams/scripts/feature-verify-record.mjs'; writeVerifyRecord('art', {})"`,
    "node -e \"import('./x.mjs').then(m=>m.recordJenVerdict({}))\"",
    "cp forged.json .playdreams/var/state/ui-baseline.json",
  ]) {
    const r = dispatch(bash(command, { agent_type: "jen" }));
    assert.equal(r.block, true, command);
    assert.equal(r.gate, "art-record-guard", command);
  }
});

test("FORGERY e2e: a non-Jen jen-verdict.mjs run is denied; a dispatched Jen subagent runs it", () => {
  for (const agent_type of ["dev", "civi", "general-purpose"]) {
    const r = dispatch(bash(RUN_VERDICT, { agent_type }));
    assert.equal(r.block, true, agent_type);
    assert.match(r.message, /may only be run BY Jen/);
  }
  assert.equal(dispatch(bash(RUN_VERDICT, { agent_type: "jen" })).block, false);
});

test("the real hook process emits the deny JSON for a non-Jen jen-verdict run", () => {
  const out = execFileSync(process.execPath, [path.join(HERE, "pretool-dispatch.mjs")], {
    windowsHide: true,
    input: JSON.stringify(bash(RUN_VERDICT, { agent_type: "dev" })),
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.match(out, /"permissionDecision":\s*"deny"/);
  assert.match(out, /may only be run BY Jen/);
});

test("identity reuses the ownership resolver: /jen marker allows; orchestrator / ambiguous deny", () => {
  assert.equal(decide(bash(RUN_VERDICT), { root: rootWithMarker("jen") }).block, false, "/jen");
  assert.equal(decide(bash(RUN_VERDICT), { root: rootWithMarker(null) }).block, true, "no marker");
  assert.equal(decide(bash(RUN_VERDICT), { root: rootWithMarker("civi") }).block, true);
  assert.equal(jenIdentity({}, { track: ["jen", "civi"] }).ok, false, "ambiguous candidates");
});

test("reads and unrelated commands pass; harness code may name the writer API", () => {
  for (const command of [
    `cat ${FV}`,
    `Get-Content ${FV}`,
    "node --test .playdreams/scripts/jen-verdict.test.mjs",
    "cat .playdreams/scripts/jen-verdict.mjs",
    "node .playdreams/scripts/run-capture.mjs scenes/ui/menu.tscn menu",
  ])
    assert.equal(decide(bash(command), { root: rootWithMarker(null) }).block, false, command);
  const code = "writeVerifyRecord('capture', rec)";
  // The harness's own repository: elsewhere no agent writes there at all (lib/harness-files.mjs).
  const cwd = makeTempDir("pd-arg-dev-");
  markAsDevRepo(cwd);
  const inHarness = {
    cwd,
    tool_name: "Write",
    tool_input: { file_path: ".playdreams/scripts/x.mjs", content: code },
  };
  assert.equal(decide(inHarness).block, false);
  const outside = {
    tool_name: "Write",
    tool_input: { file_path: "tools/forge.mjs", content: code },
  };
  assert.equal(decide(outside).block, true);
});

// terra wave6b #1 / #9: the CHEAP shell indirections an honest shortcut would reach for. The guard is a
// GUARDRAIL (owner decision A): a runtime-assembled path inside an external script is out of scope.
const SV = ".playdreams/var/state";
test("guardrail: SCM restore/checkout/stash/reset/show-redirect naming the verify state are denied", () => {
  for (const command of [
    `git checkout HEAD -- ${SV}/ui-baseline.json`,
    `git restore --source=HEAD~1 ${SV}/feature-verify.json`,
    `git stash push -- ${SV}/feature-verify.json`,
    `git reset HEAD~1 -- ${SV}/ui-hash-cache.json`,
    `git show HEAD~2:${SV}/feature-verify.json > ${SV}/feature-verify.json`,
    `git show HEAD:${SV}/feature-verify.json > C:/tmp/fv.json`,
    `git cat-file -p HEAD:${SV}/ui-baseline.json | Out-File C:/tmp/b.json`,
    `git show HEAD:${SV}/feature-verify.json | tee ${SV}/feature-verify.json`,
  ]) {
    const r = decide(bash(command), { root: rootWithMarker(null) });
    assert.equal(r.block, true, command);
  }
});

test("guardrail: interpreter one-liners naming the state (even split) or the writer API are denied", () => {
  for (const command of [
    `python -c "open('${SV}/feature-verify.json','w').write('{}')"`,
    `node -p "require('fs').writeFileSync('${SV}/ui-baseline'+'.json','{}')"`,
    `node --eval "require('fs').rmSync('${SV}/ui-hash-cache.json')"`,
    `pwsh -Command "[IO.File]::WriteAllText('${SV}/feature-verify.json','{}')"`,
    `powershell -c "[IO.File]::Delete('${SV}/ui-baseline.json')"`,
    `iex "[IO.File]::WriteAllText('${SV}/feature-verify.json','{}')"`,
    `pwsh -NoProfile -Command "& { stampUiBaseline }"`,
    `pwsh -File forge.ps1 ${SV}/feature-verify.json`,
  ]) {
    const r = decide(bash(command), { root: rootWithMarker(null) });
    assert.equal(r.block, true, command);
  }
});

test("guardrail: copy/move onto the verify state is denied (cp, mv, Copy-Item, Move-Item, robocopy, xcopy)", () => {
  for (const command of [
    `cp forged.json ${SV}/feature-verify.json`,
    `mv forged.json ${SV}/ui-baseline.json`,
    `Copy-Item forged.json ${SV}/feature-verify.json`,
    `Move-Item -Path forged.json -Destination ${SV}/ui-hash-cache.json`,
    `robocopy C:/tmp/forged ${SV} feature-verify.json`,
    `xcopy /Y forged.json .playdreams\\var\\state\\feature-verify.json`,
  ]) {
    const r = decide(bash(command), { root: rootWithMarker(null) });
    assert.equal(r.block, true, command);
  }
});

test("guardrail: read-only git and shell reads of the verify state stay allowed", () => {
  for (const command of [
    `git diff -- ${SV}/feature-verify.json`,
    `git log --oneline -- ${SV}/ui-baseline.json`,
    `git status --short`,
    `git show HEAD:${SV}/feature-verify.json`,
    `git cat-file -p HEAD:${SV}/ui-baseline.json`,
    `git blame ${SV}/ui-baseline.json`,
    `git log -p -- ${SV}/feature-verify.json`,
    `git show HEAD:${SV}/feature-verify.json | jq .art`,
    `git show HEAD:${SV}/feature-verify.json 2>&1`,
    `cat ${SV}/ui-baseline.json`,
    `Get-Content ${SV}/feature-verify.json | ConvertFrom-Json`,
  ])
    assert.equal(decide(bash(command), { root: rootWithMarker(null) }).block, false, command);
});
