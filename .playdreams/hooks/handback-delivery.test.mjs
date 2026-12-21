import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isWaiting } from "../scripts/lib/handback-block.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { BLOCKS_DIR, decideHandback, FLAGS_FILE, recordAttemptClaim } from "./handback-gate.mjs";

const REPORT = "Fixed it. ".repeat(100);
const BLOCK = "RESULT:\nstatus: done\nartifacts: a.gd\nevidence: tests passed\nquestions: none";
const WAIT = "Waiting on a background job.";

function rig() {
  const root = makeTempDir("handback-delivery-");
  const path = join(root, "agent-a1.jsonl");
  const payload = { agent_id: "a1", agent_transcript_path: path };
  const append = (type, content) =>
    appendFileSync(path, `${JSON.stringify({ type, message: { role: type, content } })}\n`);
  append("user", "ROLE: impl\nBuild the pause menu.");
  const say = (text) => append("assistant", [{ type: "text", text }]);
  const decide = (extra) => decideHandback({ ...payload, ...extra }, { root });
  return { root, payload, append, say, decide };
}

test("a report followed by the block alone gets one request to deliver both together", () => {
  const { say, decide } = rig();
  say(REPORT);
  say(BLOCK);
  const d = decide();
  assert.equal(d.action, "block");
  assert.match(d.reason, /FULL report in this final message/);
  assert.equal(decide().action, "flag");
  say(`${REPORT}\n\n${BLOCK}`);
  assert.equal(decide().action, "allow");
});

test("a split return still explains missing RESULT fields", () => {
  const { say, decide } = rig();
  say(REPORT);
  say("RESULT:\nstatus: done");
  const d = decide();
  assert.equal(d.action, "block");
  assert.match(d.reason, /'evidence:' is missing/);
  assert.match(d.reason, /FULL report in this final message/);
});

test("waiting uses no retry or claim and the subsequent report is judged normally", async () => {
  const { root, payload, say, decide } = rig();
  say(WAIT);
  const d = decide();
  assert.notEqual(d.action, "block");
  assert.equal(d.action, "allow");
  assert.equal(d.result.kind, "waiting");
  assert.equal(existsSync(join(root, BLOCKS_DIR)), false);
  // LOW: the waiting exit is let through, but always leaves a flag row.
  const flags = readFileSync(join(root, FLAGS_FILE), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(
    flags.map((f) => [f.agentId, f.kind, f.why]),
    [["a1", "waiting", "waiting exit"]],
  );
  const rows = [];
  const opts = { append: (row) => rows.push(row) };
  assert.equal(await recordAttemptClaim(payload, d, "toolu_1", opts), null);
  say(`${REPORT}\n\n${BLOCK}`);
  const completed = decide();
  assert.equal(completed.action, "allow");
  assert.equal(completed.result.kind, "ok");
  await recordAttemptClaim(payload, completed, "toolu_1", opts);
  assert.deepEqual(
    rows.map((row) => row.claimed),
    ["done"],
  );
});

test("waiting applies only to a short progress message without a block", () => {
  const prefix = "Wait for the task. ";
  assert.equal(isWaiting(prefix.padEnd(200, "x")), true);
  assert.equal(isWaiting(prefix.padEnd(201, "x")), false);
  assert.equal(isWaiting("WAITING on the agent."), true);
  assert.equal(isWaiting("Awaiting a job."), false);
  assert.equal(isWaiting("Waiting for approval."), false);
  assert.equal(isWaiting(`${WAIT}\n${BLOCK}`), false);
  const { say, decide } = rig();
  say(WAIT);
  assert.equal(decide().action, "allow");
  say(`${WAIT}\nRESULT:\nstatus: done`);
  assert.equal(decide().action, "block");
});

test("one final message with report and block passes", () => {
  const { say, decide } = rig();
  say(`${REPORT}\n\n${BLOCK}`);
  assert.equal(decide().action, "allow");
});

test("the gate counts only earlier assistant prose and text outside the final block", () => {
  const { append, say, decide } = rig();
  append("user", REPORT);
  append("assistant", [{ type: "tool_use", input: { message: REPORT } }]);
  append("assistant", "a".repeat(400));
  const longBlock = BLOCK.replace("tests passed", "e".repeat(500));
  say(longBlock);
  assert.equal(decide().action, "allow");
  append("assistant", "a".repeat(401));
  const final = (n) => ({ last_assistant_message: `${"x".repeat(n)}\n${longBlock}` });
  assert.equal(decide(final(200)).action, "allow");
  assert.equal(decide(final(199)).action, "block");
});
