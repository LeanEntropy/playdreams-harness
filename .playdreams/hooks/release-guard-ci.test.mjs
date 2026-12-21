// NEGATIVE tests for CI-approval forgery (review P0-2): no tool sets a variable the CI approval
// reads, in any shell's native spelling, and no tool starts, re-runs or approves a workflow run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CI_APPROVAL_RE } from "../scripts/lib/env-layers.mjs";
import { CI_APPROVAL_VARS } from "../scripts/lib/release-gate.mjs";
import { CI_REASON, ciForge, decide } from "./release-guard.mjs";

const shell = (command, tool = "Bash") => decide({ tool_name: tool, tool_input: { command } });

test("NEGATIVE: native env setters for every CI-approval variable are denied", () => {
  for (const [command, tool] of [
    // The review's exact repro: PowerShell's Env: provider.
    [
      "Set-Item -Path Env:GITHUB_ACTIONS -Value true; Set-Item Env:GITHUB_EVENT_NAME -Value workflow_dispatch; node .playdreams/scripts/store-deploy.mjs upload",
      "PowerShell",
    ],
    ["New-Item -Path Env:\\GITHUB_RUN_ID -Value 1", "PowerShell"],
    ["si env:GITHUB_ACTOR dev", "PowerShell"],
    ["$env:github_actions='true'", "PowerShell"],
    ["${env:GITHUB_EVENT_NAME} = 'workflow_dispatch'", "PowerShell"],
    ["[Environment]::SetEnvironmentVariable('GITHUB_ACTIONS', 'true', 'User')", "PowerShell"],
    ['[System.Environment]::SetEnvironmentVariable("GITHUB_"+"EVENT_NAME", "x")', "PowerShell"],
    ["set GITHUB_ACTIONS=true&& node x.mjs", "Bash"],
    ["export PLAYDREAMS_RELEASE_ENVIRONMENT=store-release", "Bash"],
    ["env GITHUB_EVENT_NAME=workflow_dispatch GITHUB_ACTIONS=true node x.mjs", "Bash"],
    ["declare -x GITHUB_RUN_ID=5", "Bash"],
    ["GITHUB_RUN_ATTEMPT=2 node x.mjs", "Bash"],
    [`node -e "process.env.GITHUB_ACTIONS='true'; require('child_process')"`, "Bash"],
    [`node -e "process.env['GITHUB_'+'ACTOR']='x'"`, "Bash"],
    [`python -c "import os; os.environ['GITHUB_ACTIONS']='true'"`, "Bash"],
    ["echo GITHUB_ACTIONS=true >> fastlane/.env", "Bash"],
  ])
    assert.equal(shell(command, tool).reason, CI_REASON, command);
});

test("NEGATIVE: every gh workflow run spelling, re-runs, dispatch and deployment-approval APIs", () => {
  for (const command of [
    "gh workflow run 12345678",
    "gh -R owner/repo workflow run lint.yml",
    "gh --repo owner/repo workflow run ios-listing.yml -f mode=publish",
    "gh workflow run lint.yml",
    "gh.exe workflow run 1",
    "gh run rerun 987654",
    "gh api -X POST repos/o/r/actions/runs/1/rerun",
    "gh api repos/o/r/actions/runs/1/pending_deployments -f state=approved",
    "gh api repos/o/r/actions/workflows/1/dispatches -f ref=main",
    "curl -X POST https://api.github.com/repos/o/r/actions/workflows/x/dispatch'+'es",
    "gh alias set wr 'workflow run'",
  ])
    assert.equal(shell(command).reason, CI_REASON, command);
});

test("a dotenv file never names a CI-approval variable (fastlane loads it into the lane's ENV)", () => {
  const w = (file_path, content) =>
    decide({ tool_name: "Write", tool_input: { file_path, content } });
  assert.equal(w("/p/fastlane/.env", "GITHUB_ACTIONS=true\n").reason, CI_REASON);
  assert.equal(
    w("C:\\p\\.env.local", "PLAYDREAMS_RELEASE_ENVIRONMENT=store-release").reason,
    CI_REASON,
  );
  const edit = decide({
    tool_name: "Edit",
    tool_input: { file_path: "/p/.env", old_string: "A=1", new_string: "GITHUB_EVENT_NAME=x" },
  });
  assert.equal(edit.reason, CI_REASON);
  assert.equal(w("/p/.env", "APPLE_TEAM_ID=X\n").block, false);
  assert.equal(w("/p/docs/ci.md", "GITHUB_ACTIONS=true").block, false, "not a dotenv file");
});

test("reads and unrelated gh calls pass", () => {
  for (const command of [
    'if [ "$GITHUB_ACTIONS" == "true" ]; then echo ci; fi',
    "echo ${GITHUB_RUN_ID}",
    "grep -rn GITHUB_EVENT_NAME .playdreams/scripts",
    "gh run list --workflow ios-listing.yml",
    "gh workflow list",
    "gh run view 123 --log",
  ])
    assert.equal(shell(command).block, false, command);
  assert.equal(ciForge("${GITHUB_ACTIONS:=true}"), true, "an assigning expansion sets it");
});

test("the guard, the gate and the env loader name the same CI-approval variables", () => {
  for (const v of CI_APPROVAL_VARS) {
    assert.equal(ciForge(`${v}=1`), true, v);
    assert.ok(CI_APPROVAL_RE.test(v), `env-layers ignores ${v} from files`);
  }
});
