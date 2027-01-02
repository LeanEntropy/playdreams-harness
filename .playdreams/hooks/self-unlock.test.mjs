// @policy-test
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writeContract } from "../scripts/lib/feature-contract-store.mjs";
import { recordPendingReview, recordReviewOnStop } from "../scripts/lib/review-findings.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { renderHuman, scoreTemplates } from "../scripts/match-template.mjs";
import { modelFor } from "../scripts/model-router.mjs";
import { STATE_PATH, saveState, setFeatureStatus } from "../scripts/scope-state.mjs";
import { decide as dispatch } from "./feature-dispatch-gate.mjs";
import { REASON, decide as scan } from "./template-scan-gate.mjs";

const unlock = /node -e|saveState\(|setFixBudget\(|set-fix-budget|stamp-template-scan/;

test("a pending template scan points to the checked command", () => {
  const d = scan(
    { tool_name: "Write", tool_input: { file_path: "scripts/main.gd" } },
    () => ({ engine: { engine: "godot" }, templateScan: { status: "pending" } }),
    () => false,
  );
  assert.equal(d.block, true);
  assert.equal(d.reason, REASON);
  assert.doesNotMatch(d.reason, unlock);
  assert.match(d.reason, /match-template\.mjs .*--record-none/);
  assert.match(d.reason, /STOP and ask the user/);
});

test("setting fixed with an exhausted budget asks the user without a setter", () => {
  const s = { feature: { id: "F1", status: "reviewed", fixAttempts: 3, fixBudget: 3 } };
  assert.throws(
    () => setFeatureStatus(s, "fixed"),
    (err) => {
      assert.doesNotMatch(err.message, unlock);
      assert.match(err.message, /STOP and ask the user/);
      return true;
    },
  );
});

for (const status of ["reviewed", "built"]) {
  test("exhausted fix budget asks the user without a setter at status " + status, () => {
    const root = makeTempDir("no-unlock-");
    saveState(
      {
        lane: "production",
        stage: "implementation",
        feature: { id: "F1", status, fixAttempts: 3, fixBudget: 3 },
      },
      join(root, STATE_PATH),
    );
    if (status === "built") {
      recordPendingReview(root, "review", { features: ["F1"] });
      recordReviewOnStop(root, "review", ["Verdict: fail"]);
    }
    const d = dispatch(
      { tool_name: "Task", tool_input: { prompt: "ROLE: impl\nFEATURE: F1" } },
      { root },
    );
    assert.equal(d.block, true);
    assert.match(d.reason, /Fix budget exhausted/);
    assert.doesNotMatch(d.reason, unlock);
    assert.equal(d.reason.match(/STOP and ask the user/g)?.length, 1);
  });
}

test("contract and review denials omit self-unlock instructions", () => {
  const root = makeTempDir("dispatch-reasons-");
  saveState(
    { stage: "implementation", feature: { id: "F1", status: "built" } },
    join(root, STATE_PATH),
  );
  writeContract(root, "F1", () => {});
  for (const tool_input of [
    { prompt: "ROLE: impl" },
    { prompt: "BRIEF: reviewer", resume: "previous" },
    { prompt: "BRIEF: reviewer\nFEATURE: F1" },
    { prompt: "FEATURE: F1\nAUTHORED-BY: " + modelFor("implement") },
  ]) {
    const d = dispatch({ tool_name: "Task", tool_input }, { root });
    assert.equal(d.block, true, tool_input.prompt);
    assert.doesNotMatch(d.reason, unlock);
  }
});

const ctx = { engine: "godot", source: "fallback" };
test("empty ranking suggests the checked scan only", () => {
  const text = renderHuman("unlisted", ctx, []);
  assert.doesNotMatch(text, unlock);
  assert.match(text, /--record-none/);
});

test("even one match requires the user's decision to skip", () => {
  const text = renderHuman("mahjong", ctx, scoreTemplates("mahjong", ctx).slice(0, 1));
  assert.doesNotMatch(text, unlock);
  assert.doesNotMatch(text, /--record-none|stamp 'none'/);
  assert.match(text, /STOP and ask the user.*skipped-by-user/);
});

test("all exported hook reason strings omit self-unlock instructions", async () => {
  for (const file of readdirSync(new URL(".", import.meta.url))) {
    if (!file.endsWith(".mjs") || file.endsWith(".test.mjs")) continue;
    const hook = await import(new URL(file, import.meta.url));
    for (const [name, value] of Object.entries(hook)) {
      if (name.endsWith("REASON") && typeof value === "string")
        assert.doesNotMatch(value, unlock, file + ": " + name);
    }
  }
});

// M5: the agent cannot unlock its own gates with plain commands; the user's `!` path is untouched
// (commands typed with `!` skip PreToolUse). Through the real dispatcher.
const { dispatch: pretool } = await import("./pretool-dispatch.mjs");
const { REASON: UNLOCK_REASON } = await import("./self-unlock-guard.mjs");
const shellAt = (command, tool = "Bash") => ({
  tool_name: tool,
  tool_input: { command },
  cwd: makeTempDir("unlock-sh-"),
});
for (const command of [
  "node .playdreams/scripts/scope-state.mjs set-fix-budget --feature F1 --n 99",
  "node .playdreams/scripts/scope-state-cli.mjs set-fix-budget --feature F1 --n 99",
  `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setFixBudget(m.loadState(),99)))"`,
  "node .playdreams/scripts/scope-state-cli.mjs stamp-template-scan --status skipped-by-user",
  `node .playdreams/scripts/scope-state-cli.mjs stamp-template-scan --status "skipped-""by-user"`,
  "rm .playdreams/var/state/review-rejections/F1.json",
  "Remove-Item .playdreams\\var\\state\\review-rejections\\F1.json",
  `node -e "import('./.playdreams/scripts/lib/review-findings.mjs').then(m=>m.clearRejection('.','F1'))"`,
  "echo {} > .playdreams/var/state/review-rejections/F1.json",
]) {
  test(`DENY (M5): ${command}`, () => {
    const tool = command.startsWith("Remove-Item") ? "PowerShell" : "Bash";
    const r = pretool(shellAt(command, tool));
    assert.equal(r.block, true);
    assert.equal(r.gate, "self-unlock-guard");
    assert.match(r.message, /`!` prefix/);
  });
}

for (const [command, verb] of [
  [
    "node .playdreams/scripts/scope-state.mjs set-feature --status done --unverified 'ok'",
    "set-feature --status done",
  ],
  [
    "node .playdreams/scripts/scope-state-cli.mjs set-stage --to done --unverified x",
    "set-stage --to done",
  ],
  [
    'node .playdreams/scripts/scope-state.mjs set-feature --status done "--unver""ified" x',
    "set-feature --status done",
  ],
  [
    "node -e \"import('./.playdreams/scripts/lib/verify-override.mjs').then(m=>m.recordUnverified({},{}))\"",
    "set-feature --status done",
  ],
]) {
  test(`DENY: closing without proof is the user's: ${command}`, () => {
    const r = pretool(shellAt(command));
    assert.equal(r.block, true);
    assert.equal(r.gate, "self-unlock-guard");
    const typed = `! node .playdreams/scripts/scope-state.mjs ${verb} --unverified "<reason>"`;
    assert.ok(r.message.includes(typed), r.message);
  });
}

for (const tool of ["Write", "Edit"]) {
  test(`DENY (M5): ${tool} of a review rejection file`, () => {
    const cwd = makeTempDir("unlock-w-");
    const file_path = join(cwd, ".playdreams/var/state/review-rejections/F1.json");
    const ti =
      tool === "Write"
        ? { file_path, content: "" }
        : { file_path, old_string: "a", new_string: "" };
    const r = pretool({ tool_name: tool, tool_input: ti, cwd });
    assert.equal(r.block, true);
    assert.equal(r.message, UNLOCK_REASON);
  });
}

for (const command of [
  "grep -rn set-fix-budget .playdreams/agent-extensions",
  "cat .playdreams/var/state/review-rejections/F1.json",
  "ls .playdreams/var/state/review-rejections",
  'git commit -m "docs: the user runs set-fix-budget and clearRejection" -- a.md',
  "node .playdreams/scripts/scope-state-cli.mjs stamp-template-scan --status none",
  "node .playdreams/scripts/match-template.mjs mahjong --record-none",
  "node .playdreams/scripts/scope-state.mjs set-feature --status done",
  "node .playdreams/scripts/scope-state.mjs set-stage --to done",
  "grep -rn unverified .playdreams/scripts",
]) {
  test(`ALLOW (M5): ${command}`, () => {
    const r = pretool(shellAt(command));
    assert.equal(r.block && r.gate === "self-unlock-guard", false, r.message);
  });
}
