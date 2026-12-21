// LESSON CAPTURE AT SubagentStop. A background dispatch's PostToolUse result is only the launch
// receipt (`status: "async_launched"`), so its lesson lines were never seen: the field project ran
// ~97% of its dispatches in the background and staged nothing. The subagent's own final message is
// read at SubagentStop (payload `last_assistant_message`, else its transcript tail), attributed from
// the runtime's meta sidecar, and staged exactly once — a resumed agent, a multi-turn teammate and a
// foreground dispatch that hits both capture points never stage or mark twice.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { captureLessons } from "../../hooks/log-dispatch.mjs";
import { readCandidates } from "../lesson-events.mjs";
import { NEUTRAL, project } from "./agent-lesson.fixtures.test.mjs";
import { onPostTool, onSubagentStop } from "./agent-lesson-hooks.mjs";
import { MARKS, readLines } from "./agent-lesson-store.mjs";

delete process.env.CLAUDE_PROJECT_DIR;
const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "../../hooks/ownership-grant.mjs");
const godot = () =>
  project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
const LESSON = `Done.\n- lesson: [method universal] ${NEUTRAL}\nused: fk-engineering-method-0123456789`;

/** A runtime-shaped session dir: transcript, subagent transcript and its meta sidecar. */
function session(root, agentId, meta, finalText) {
  const dir = join(root, "_transcripts");
  const sub = join(dir, "s1", "subagents");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(dir, "s1.jsonl"), "");
  writeFileSync(join(sub, `agent-${agentId}.meta.json`), JSON.stringify(meta));
  const tp = join(sub, `agent-${agentId}.jsonl`);
  const rec = { type: "assistant", message: { content: [{ type: "text", text: finalText }] } };
  writeFileSync(tp, `${JSON.stringify(rec)}\n`);
  return { transcript_path: join(dir, "s1.jsonl"), agent_transcript_path: tp };
}
const stopPayload = (root, agentId, paths, extra = {}) => ({
  hook_event_name: "SubagentStop",
  cwd: root,
  session_id: "s1",
  agent_id: agentId,
  agent_type: "general-purpose",
  ...paths,
  ...extra,
});
const marks = (root) => readLines(root, MARKS);

test("a background agent's SubagentStop stages its lesson exactly once (last_assistant_message)", async () => {
  const root = godot();
  const launch = await captureLessons({
    tool_name: "Agent",
    cwd: root,
    session_id: "s1",
    tool_use_id: "toolu_bg",
    tool_input: {
      subagent_type: "general-purpose",
      prompt: `end with lesson: [method universal] ${NEUTRAL}`,
    },
    tool_response: {
      status: "async_launched",
      agentId: "abg",
      prompt: `lesson: [method universal] ${NEUTRAL}`,
    },
  });
  assert.equal(launch, null, "the launch receipt is never read as the agent's result");
  const paths = session(root, "abg", { agentType: "general-purpose", toolUseId: "toolu_bg" }, "");
  const r = await onSubagentStop(
    stopPayload(root, "abg", paths, { last_assistant_message: LESSON }),
  );
  assert.equal(r.staged.length, 1);
  const [c] = readCandidates(root);
  assert.equal(c.role, "engineering");
  assert.equal(c.source, "dispatch");
  assert.equal(marks(root).length, 1);
});

test("with no last_assistant_message the final text is read from agent_transcript_path", async () => {
  const root = godot();
  const paths = session(
    root,
    "atp",
    { agentType: "general-purpose", toolUseId: "toolu_t" },
    LESSON,
  );
  const r = await onSubagentStop(stopPayload(root, "atp", paths));
  assert.equal(r.staged.length, 1);
  assert.equal(readCandidates(root).length, 1);
});

test("a resumed agent's second SubagentStop does not double-stage or double-mark", async () => {
  const root = godot();
  const paths = session(root, "ares", { agentType: "general-purpose", toolUseId: "toolu_r" }, "");
  await onSubagentStop(stopPayload(root, "ares", paths, { last_assistant_message: LESSON }));
  const again = await onSubagentStop(
    stopPayload(root, "ares", paths, { last_assistant_message: `Follow-up done.\n${LESSON}` }),
  );
  assert.equal(again.staged.length, 0);
  assert.equal(readCandidates(root).length, 1);
  assert.equal(marks(root).length, 1, "the same mark from the same dispatch lands once");
});

test("foreground: PostToolUse then SubagentStop for the same dispatch stage and mark once", async () => {
  const root = godot();
  await onPostTool({
    tool_name: "Task",
    cwd: root,
    session_id: "s1",
    tool_use_id: "toolu_fg",
    tool_input: { subagent_type: "general-purpose" },
    tool_response: { content: [{ type: "text", text: LESSON }] },
  });
  const paths = session(root, "afg", { agentType: "general-purpose", toolUseId: "toolu_fg" }, "");
  const r = await onSubagentStop(
    stopPayload(root, "afg", paths, { last_assistant_message: LESSON }),
  );
  assert.equal(r.staged.length, 0);
  assert.equal(readCandidates(root).length, 1);
  assert.equal(marks(root).length, 1);
});

test("a named teammate is attributed from the meta sidecar's customAgentType, not its name", async () => {
  const root = godot();
  const meta = { agentType: "dani-060-release", customAgentType: "dani", spawnedAgentType: "dani" };
  const paths = session(root, "atm", meta, "");
  await onSubagentStop(
    stopPayload(root, "atm", paths, {
      agent_type: "dani-060-release",
      last_assistant_message: LESSON,
    }),
  );
  const [c] = readCandidates(root);
  assert.equal(c.role, "dani", "persona from the sidecar, edge from the agent id");
});

test("end to end: the SubagentStop hook process stages a background agent's lesson once", () => {
  const root = godot();
  const paths = session(
    root,
    "aproc",
    { agentType: "general-purpose", toolUseId: "toolu_p" },
    LESSON,
  );
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  const input = JSON.stringify(stopPayload(root, "aproc", paths));
  for (let i = 0; i < 2; i++)
    execFileSync(process.execPath, [HOOK], { windowsHide: true, input, env });
  const cs = readCandidates(root);
  assert.equal(cs.length, 1);
  assert.match(readFileSync(join(root, MARKS), "utf8"), /fk-engineering-method-0123456789/);
  assert.equal(marks(root).length, 1);
});
