// @policy-exempt: unit test of attempt-verdict-guard
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./attempt-verdict-guard.mjs";
import { recordAttemptStart } from "./dispatch-tool-checks.mjs";
import { checksFor, loadGroups } from "./pretool-dispatch.mjs";

const cmd =
  "node .playdreams/scripts/run-log.mjs verdict --attempt toolu_1 --outcome pass --by review --artifact a";

test("a subagent cannot write an attempt verdict; the main session can", () => {
  const p = (o) => decide({ tool_input: { command: cmd }, ...o });
  assert.equal(p({ tool_name: "Bash", agent_id: "a1" }).block, true);
  assert.equal(p({ tool_name: "PowerShell", agent_id: "a1" }).block, true);
  assert.equal(p({ tool_name: "Bash" }).block, false);
  const add = "node .playdreams/scripts/run-log.mjs add --role x --model opus --outcome pass";
  assert.equal(
    decide({ tool_name: "Bash", agent_id: "a1", tool_input: { command: add } }).block,
    false,
  );
});

test("the verdict operation is denied however it is spelled (quotes, PowerShell, = flags)", () => {
  const block = (tool_name, command) =>
    decide({ tool_name, agent_id: "a1", tool_input: { command } }).block;
  const spellings = [
    'node .playdreams/scripts/run-log.mjs "verdict" --by review --attempt t --outcome pass',
    "node .playdreams/scripts/run-log.mjs 'verdict' --by review --attempt t --outcome pass",
    'node ".playdreams/scripts/run-log.mjs" "verdict" --by=review --outcome=pass',
    "node .playdreams/scripts/run-log.mjs ver'di'ct --by=review",
    "node .playdreams/scripts/run-log.mjs ver\\dict --by review",
    "cd x && node ./run-log.mjs  'verdict' --attempt=t",
    "bash -c \"node .playdreams/scripts/run-log.mjs 'verdict' --by review\"",
    "echo $(node .playdreams/scripts/run-log.mjs 'verdict' --by review)",
  ];
  for (const s of spellings) assert.equal(block("Bash", s), true, `bash: ${s}`);
  const ps = [
    "& node '.playdreams\\scripts\\run-log.mjs' 'verdict' --by review",
    'node .playdreams\\scripts\\run-log.mjs "verdict" --by=review',
    "node .playdreams\\scripts\\run-log.mjs ver`dict --by review",
    "node .playdreams/scripts/run-log.mjs --% verdict --by review",
    "powershell -Command \"node .playdreams/scripts/run-log.mjs 'verdict'\"",
  ];
  for (const s of ps) assert.equal(block("PowerShell", s), true, `ps: ${s}`);
  const allowed = [
    "node .playdreams/scripts/run-log.mjs add --role x --notes 'verdict pending'",
    "node .playdreams/scripts/run-log.mjs --summary",
    "grep -n verdict .playdreams/scripts/run-log.mjs",
  ];
  for (const s of allowed) assert.equal(block("Bash", s), false, `allowed: ${s}`);
});

test("the guard is wired into the shell checks", async () => {
  await loadGroups(["shell"]);
  assert.ok(checksFor({ tool_name: "Bash" }).some((c) => c.name === "attempt-verdict-guard"));
});

test("a dispatch that passes the gates records its attempt start row", async () => {
  await loadGroups(["dispatch"]);
  const names = checksFor({ tool_name: "Task" }).map((c) => c.name);
  assert.equal(names.at(-1), "attempt-start", "last, after every gate that can refuse");
  const rows = [];
  const d = recordAttemptStart(
    {
      tool_name: "Task",
      tool_use_id: "toolu_s",
      tool_input: { subagent_type: "jen", model: "opus" },
    },
    (e) => rows.push(e),
  );
  assert.equal(d.block, false);
  assert.equal(rows[0].phase, "start");
  assert.equal(rows[0].attemptId, "toolu_s");
  assert.equal(recordAttemptStart({ tool_name: "Task" }, (e) => rows.push(e)).block, false);
  assert.equal(rows.length, 1, "no id, no row");
});
